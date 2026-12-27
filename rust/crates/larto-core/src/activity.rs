//! Align three bounded, independent diagnostic buffers on an observation time.
//! Never accept page content, URLs, document or invocation identifiers.
use serde::{Deserialize, Serialize};

const LIMITS: [usize; 3] = [500, 300, 300];
const MAX_SAFE: i64 = (1 << 53) - 1;

#[derive(Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Source {
    Console,
    Network,
    Jsapi,
}

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Event {
    source: Source,
    offset_ms: i64,
    duration_ms: u64,
    problem: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Snapshot {
    events: Vec<Event>,
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Window {
    radius_ms: i64,
    rows: Vec<usize>,
    problems: Vec<usize>,
    counts: [usize; 3],
}

#[derive(Serialize, Default)]
pub struct Timeline {
    windows: [Window; 3],
    crossing: Vec<usize>,
}

fn validate(events: &[Event]) -> Option<()> {
    if events.len() > LIMITS.iter().sum::<usize>() {
        return None;
    }
    let mut left = LIMITS;
    for event in events {
        let room = &mut left[event.source as usize];
        *room = room.checked_sub(1)?;
        if !(-MAX_SAFE..=MAX_SAFE).contains(&event.offset_ms)
            || event.duration_ms > MAX_SAFE as u64
            || event.offset_ms + event.duration_ms as i64 > MAX_SAFE
            || (event.source == Source::Console && event.duration_ms > 0)
        {
            return None;
        }
    }
    Some(())
}

impl Snapshot {
    pub fn analyze(&self) -> Option<Timeline> {
        validate(&self.events)?;
        // Inputs already preserve capture order within each source. Keep ties
        // stable without claiming sub-millisecond ordering across processes.
        let mut order: Vec<_> = (0..self.events.len()).collect();
        order.sort_by_key(|&i| self.events[i].offset_ms);
        let mut result = Timeline {
            windows: [500, 2000, 10000].map(|radius_ms| Window {
                radius_ms,
                ..Window::default()
            }),
            crossing: vec![],
        };
        for index in order {
            let event = self.events[index];
            let start = event.offset_ms;
            let end = start + event.duration_ms as i64;
            if start < 0 && end > 0 {
                result.crossing.push(index);
            }
            for window in &mut result.windows {
                // Points exactly on either edge are visible. Long requests
                // intersect the window even if they began outside it.
                if start > window.radius_ms || end < -window.radius_ms {
                    continue;
                }
                window.rows.push(index);
                window.counts[event.source as usize] += 1;
                if event.problem {
                    window.problems.push(index);
                }
            }
        }
        Some(result)
    }
}

/// Positions refer to the already filtered list, never to a browser or account ID.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Selection {
    events: Vec<Event>,
    selected: usize,
    reference: Option<usize>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    key_rows: Vec<usize>,
    problems: usize,
    crossing: usize,
    counts: [usize; 3],
}

impl Selection {
    pub fn summarize(&self) -> Option<Summary> {
        const LIMIT: usize = 16;
        let rows = &self.events;
        validate(rows)?;
        if self.selected >= rows.len() || rows.windows(2).any(|w| w[0].offset_ms > w[1].offset_ms) {
            return None;
        }
        if let Some(index) = self.reference {
            let event = rows.get(index)?;
            if event.offset_ms != 0 && event.offset_ms + event.duration_ms as i64 != 0 {
                return None;
            }
        }

        // At most 16 protected positions: both edges, two neighborhoods,
        // the first/last problem per source and the two longest spans.
        let mut keep = std::collections::BTreeSet::from([0, rows.len() - 1]);
        for index in [Some(self.selected), self.reference].into_iter().flatten() {
            keep.extend(index.saturating_sub(1)..=(index + 1).min(rows.len() - 1));
        }
        let mut counts = [0; 3];
        let mut first = [None; 3];
        let mut last = [None; 3];
        let mut longest: [Option<usize>; 3] = [None; 3];
        let mut problems = 0;
        let mut crossing = 0;
        for (i, row) in rows.iter().enumerate() {
            let source = row.source as usize;
            counts[source] += 1;
            if row.problem {
                problems += 1;
                first[source].get_or_insert(i);
                last[source] = Some(i);
            }
            if row.offset_ms < 0 && row.offset_ms + row.duration_ms as i64 > 0 {
                crossing += 1;
            }
            if row.duration_ms > longest[source].map_or(0, |prev| rows[prev].duration_ms) {
                longest[source] = Some(i);
            }
        }
        keep.extend(first.into_iter().chain(last).chain(longest).flatten());
        if keep.len() < LIMIT {
            // Fill by problem severity and distance of the span to zero.
            // Stable ties retain the user's visible ordering.
            let mut rest: Vec<_> = (0..rows.len()).filter(|i| !keep.contains(i)).collect();
            rest.sort_by_key(|&i| {
                let row = rows[i];
                let end = row.offset_ms + row.duration_ms as i64;
                (!row.problem, row.offset_ms.max(-end).max(0))
            });
            keep.extend(rest.into_iter().take(LIMIT - keep.len()));
        }
        Some(Summary {
            key_rows: keep.into_iter().collect(),
            problems,
            crossing,
            counts,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn item(source: Source, offset_ms: i64, duration_ms: u64) -> Event {
        Event {
            source,
            offset_ms,
            duration_ms,
            problem: source == Source::Console,
        }
    }
    #[test]
    fn long_spans_stable_ties_and_inclusive_endpoints() {
        use Source::*;
        let report = Snapshot {
            events: vec![
                item(Network, -15000, 15001),
                item(Console, 0, 0),
                item(Jsapi, 0, 98),
                item(Console, -500, 0),
                item(Console, 500, 0),
                item(Network, -501, 1),
                item(Console, 2000, 0),
                item(Console, 10000, 0),
                item(Console, 10001, 0),
                item(Jsapi, -520, 520),
            ],
        }
        .analyze()
        .unwrap();
        assert_eq!(report.crossing, [0]);
        let [small, mid, large] = report.windows;
        assert_eq!(small.rows, [0, 9, 5, 3, 1, 2, 4]);
        assert_eq!(small.problems, [3, 1, 4]);
        assert_eq!(small.counts, [3, 2, 2]);
        assert_eq!(mid.rows.last(), Some(&6));
        assert_eq!(large.rows.last(), Some(&7));
    }

    #[test]
    fn compact_selection_keeps_context_and_problem_boundaries() {
        use Source::*;
        let mut events: Vec<_> = (-30..=30).map(|i| item(Console, i, 0)).collect();
        events[3] = item(Network, -27, 50);
        events[5] = item(Jsapi, -25, 25);
        let report = Selection {
            events,
            selected: 50,
            reference: Some(30),
        }
        .summarize()
        .unwrap();
        assert_eq!(report.counts, [59, 1, 1]);
        assert_eq!((report.problems, report.crossing), (59, 1));
        assert_eq!(
            report.key_rows,
            [0, 3, 5, 26, 27, 28, 29, 30, 31, 32, 33, 34, 49, 50, 51, 60]
        );
    }

    #[test]
    fn filtered_reference_and_duplicate_times_do_not_add_rows() {
        use Source::*;
        let mut selection = Selection {
            events: vec![item(Network, -10, 9), item(Jsapi, -10, 10)],
            selected: 0,
            reference: None,
        };
        let result = selection.summarize().unwrap();
        assert_eq!(result.key_rows, [0, 1]);
        assert_eq!(result.crossing, 0);
        selection.reference = Some(1);
        assert!(selection.summarize().is_some());
        selection.reference = Some(0);
        assert!(selection.summarize().is_none());
        selection.reference = None;
        selection.events.push(item(Console, -11, 0));
        assert!(selection.summarize().is_none());
    }

    #[test]
    fn validates_independent_limits_and_js_integer_sums() {
        use Source::*;
        let mut events = vec![item(Console, 0, 0); 500];
        events.extend(vec![item(Jsapi, 0, 0); 300]);
        events.extend(vec![item(Network, 0, 0); 300]);
        assert_eq!(
            Snapshot { events }.analyze().unwrap().windows[0].rows.len(),
            1100
        );
        for events in [
            vec![item(Console, 0, 0); 501],
            vec![item(Network, 0, 0); 301],
            vec![item(Jsapi, 0, 0); 301],
            vec![item(Console, 0, 1)],
            vec![item(Network, MAX_SAFE, 1)],
            vec![item(Jsapi, i64::MIN, 0)],
            vec![item(Network, 0, u64::MAX)],
        ] {
            assert!(Snapshot { events }.analyze().is_none())
        }
    }
    #[test]
    fn rejects_text_and_identifiers() {
        for extra in ["id", "message", "method", "url", "timestamp"] {
            let mut event = serde_json::json!({"source":"network","offsetMs":-11,"durationMs":20,"problem":false});
            event[extra] = serde_json::json!("private");
            assert!(
                serde_json::from_value::<Snapshot>(serde_json::json!({"events":[event]})).is_err()
            );
        }
    }
}
