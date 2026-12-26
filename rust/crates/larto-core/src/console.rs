//! Group page diagnostics by opaque first-occurrence indexes. Message bodies,
//! source URLs, timestamps and user filters stay in Electron.
use serde::{Deserialize, Serialize};

#[derive(Deserialize, Copy, Clone, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Level {
    Verbose,
    Info,
    Warning,
    Error,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Row {
    level: Level,
    current: bool,
    key: usize,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Snapshot {
    rows: Vec<Row>,
    // Sent only after eviction. No load IDs, text, source names or timestamps.
    history: Option<History>,
    // Only row offsets cross the bridge. An empty current load has no range.
    starts: Option<Vec<usize>>,
    #[serde(rename = "includeErrors", default)]
    include_errors: bool,
}

#[derive(Deserialize, Serialize, Copy, Clone)]
#[serde(deny_unknown_fields)]
struct Totals {
    total: u64,
    errors: u64,
}

impl Totals {
    fn excluding(self, part: Self) -> Option<Self> {
        let total = self.total.checked_sub(part.total)?;
        let errors = self.errors.checked_sub(part.errors)?;
        (part.errors <= part.total && errors <= total).then_some(Self { total, errors })
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct History {
    received: Totals,
    // Entries from loads that are no longer present at all.
    earlier: Totals,
}

#[derive(Default, Serialize)]
struct Counts {
    error: usize,
    warning: usize,
    info: usize,
    verbose: usize,
}

impl Counts {
    fn add(&mut self, level: Level) {
        match level {
            Level::Error => self.error += 1,
            Level::Warning => self.warning += 1,
            Level::Info => self.info += 1,
            Level::Verbose => self.verbose += 1,
        }
    }
}

#[derive(Serialize)]
struct Group {
    first: usize,
    last: usize,
    count: usize,
    // Only repeated messages need a path back into the chronological buffer.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    members: Vec<usize>,
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
struct Load {
    #[serde(skip_serializing_if = "Option::is_none")]
    omitted: Option<Totals>,
    first: usize,
    last: usize,
    counts: Counts,
    first_error: Option<usize>,
}

#[derive(Serialize, Default)]
pub struct Report {
    #[serde(skip_serializing_if = "Option::is_none")]
    omitted: Option<Totals>,
    groups: Vec<Group>,
    current: Counts,
    all: Counts,
    // Older clients check the exact shape of the grouping-only response.
    #[serde(skip_serializing_if = "Option::is_none")]
    loads: Option<Vec<Load>>,
    // These positions refer to individual occurrences, before collapsing groups.
    #[serde(rename = "errorRows", skip_serializing_if = "Option::is_none")]
    error_rows: Option<Vec<usize>>,
}

impl Snapshot {
    fn loads(&self, starts: &[usize]) -> Option<Vec<Load>> {
        if starts.len() > self.rows.len() || (!self.rows.is_empty() && starts.first() != Some(&0)) {
            return None;
        }
        let mut loads = Vec::with_capacity(starts.len());
        for (index, &first) in starts.iter().enumerate() {
            let end = starts.get(index + 1).copied().unwrap_or(self.rows.len());
            let rows = self.rows.get(first..end)?;
            let current = rows.first()?.current;
            if current && end != self.rows.len() {
                return None;
            }
            let mut load = Load {
                first,
                last: end - 1,
                ..Load::default()
            };
            for (offset, row) in rows.iter().enumerate() {
                if row.current != current || row.key < first {
                    return None;
                }
                load.counts.add(row.level);
                if row.level == Level::Error {
                    load.first_error.get_or_insert(first + offset);
                }
            }
            loads.push(load);
        }
        Some(loads)
    }

    pub fn analyze(&self) -> Option<Report> {
        if self.rows.len() > 500 {
            return None;
        }
        let mut report = Report {
            error_rows: self.include_errors.then(Vec::new),
            ..Report::default()
        };
        if let Some(starts) = &self.starts {
            report.loads = Some(self.loads(starts)?);
        }
        let mut indexes = vec![None; self.rows.len()];
        for (i, row) in self.rows.iter().enumerate() {
            if row.key > i {
                return None;
            }
            let root = &self.rows[row.key];
            if root.level != row.level || root.current != row.current {
                return None;
            }
            report.all.add(row.level);
            if let Some(errors) = &mut report.error_rows {
                if row.level == Level::Error {
                    errors.push(i);
                }
            }
            if row.current {
                report.current.add(row.level);
            }
            if i == row.key {
                indexes[i] = Some(report.groups.len());
                report.groups.push(Group {
                    first: i,
                    last: i,
                    count: 1,
                    members: Vec::new(),
                });
            } else {
                let group = &mut report.groups[indexes[row.key]?];
                if group.members.is_empty() {
                    group.members.push(group.first);
                }
                group.members.push(i);
                group.last = i;
                group.count += 1;
            }
        }
        if let Some(history) = &self.history {
            // FIFO eviction can cut into the oldest surviving load only.
            let first = report.loads.as_mut()?.first_mut()?;
            let missing = history.received.excluding(Totals {
                total: self.rows.len() as u64,
                errors: report.all.error as u64,
            })?;
            let within_load = missing.excluding(history.earlier)?;
            report.omitted = (missing.total > 0).then_some(missing);
            first.omitted = (within_load.total > 0).then_some(within_load);
        }
        report
            .groups
            .sort_unstable_by_key(|group| std::cmp::Reverse(group.last));
        Some(report)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn eviction_distinguishes_lost_loads_from_the_first_retained_load() {
        let analyze = |total, errors, prior, prior_errors| {
            let input: Snapshot = serde_json::from_value(json!({
                "history": {"received":{"total":total,"errors":errors},
                            "earlier":{"total":prior,"errors":prior_errors}},
                "rows":[{"key":0,"level":"error","current":false},
                        {"key":1,"level":"info","current":true}],
                "starts":[0,1]
            }))
            .unwrap();
            input.analyze().map(|r| json!(r))
        };
        let plan = analyze(10, 4, 5, 2).unwrap();
        assert_eq!(plan["omitted"], json!({"total":8,"errors":3}));
        assert_eq!(plan["loads"][0]["omitted"], json!({"total":3,"errors":1}));
        assert!(plan["loads"][1].get("omitted").is_none());
        let boundary = analyze(10, 4, 8, 3).unwrap();
        assert!(boundary["loads"][0].get("omitted").is_none());
        for args in [
            (1, 1, 0, 0),
            (3, 0, 0, 0),
            (3, 3, 0, 0),
            (4, 2, 0, 1),
            (4, 2, 3, 0),
            (4, 2, 2, 0),
            (4, 2, 2, 2),
        ] {
            assert!(analyze(args.0, args.1, args.2, args.3).is_none());
        }
    }

    #[test]
    fn loads_use_retained_offsets_and_allow_an_empty_current_document() {
        let snapshot: Snapshot = serde_json::from_value(json!({"starts":[0,1],"rows":[
            {"key":0,"level":"info","current":false},
            {"key":1,"level":"warning","current":false},
            {"key":2,"level":"error","current":false},
            {"key":2,"level":"error","current":false}
        ]}))
        .unwrap();
        let plan = json!(snapshot.analyze().unwrap());
        assert_eq!(
            plan["loads"],
            json!([
                {"first":0,"last":0,"firstError":null,"counts":{"info":1,"warning":0,"error":0,"verbose":0}},
                {"first":1,"last":3,"firstError":2,"counts":{"info":0,"warning":1,"error":2,"verbose":0}}
            ])
        );
        assert_eq!(plan["current"]["error"], 0);
    }

    #[test]
    fn errors_keep_every_occurrence_across_loads_when_requested() {
        let mut snapshot: Snapshot = serde_json::from_value(json!({"starts":[0,2],"rows":[
            {"key":0,"level":"error","current":false},
            {"key":1,"level":"info","current":false},
            {"key":2,"level":"error","current":true},
            {"key":3,"level":"warning","current":true},
            {"key":2,"level":"error","current":true}
        ]}))
        .unwrap();
        assert!(json!(snapshot.analyze().unwrap())
            .get("errorRows")
            .is_none());
        snapshot.include_errors = true;
        assert_eq!(
            json!(snapshot.analyze().unwrap())["errorRows"],
            json!([0, 2, 4])
        );
        let empty: Snapshot =
            serde_json::from_value(json!({"rows":[],"includeErrors":true})).unwrap();
        assert_eq!(json!(empty.analyze().unwrap())["errorRows"], json!([]));
    }

    #[test]
    fn interleaved_occurrences_keep_their_individual_positions() {
        let rows: Vec<_> = [0, 1, 0, 3, 1, 0]
            .iter()
            .map(|key| json!({"key":key,"level":"info","current":true}))
            .collect();
        let snapshot: Snapshot = serde_json::from_value(json!({"rows":rows})).unwrap();
        assert_eq!(
            json!(snapshot.analyze().unwrap())["groups"],
            json!([
                {"first":0,"last":5,"count":3,"members":[0,2,5]},
                {"first":1,"last":4,"count":2,"members":[1,4]},
                {"first":3,"last":3,"count":1}
            ])
        );
    }

    #[test]
    fn counts_individual_messages_and_orders_groups_by_last_occurrence() {
        let snapshot: Snapshot = serde_json::from_value(json!({"rows":[
            {"key":0,"level":"error","current":false},
            {"key":1,"level":"error","current":true},
            {"key":2,"level":"verbose","current":true},
            {"key":1,"level":"error","current":true}
        ]}))
        .unwrap();
        let plan = json!(snapshot.analyze().unwrap());
        assert_eq!(
            plan["groups"],
            json!([
               {"first":1,"last":3,"count":2,"members":[1,3]},
               {"first":2,"last":2,"count":1},
               {"first":0,"last":0,"count":1}
            ])
        );
        assert_eq!(plan["all"]["error"], 3);
        assert_eq!(plan["current"]["error"], 2);
        assert_eq!(plan["current"]["verbose"], 1);
    }
}
