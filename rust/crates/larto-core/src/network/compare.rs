//! Compare two bounded samples. The host assigns groups without sending URLs.
use super::State;
use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Comparison {
    groups: Vec<Group>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Group {
    before: Vec<Sample>,
    after: Vec<Sample>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Sample {
    state: State,
    duration_ms: u64,
    cached: bool,
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
struct Stats {
    total: usize,
    failed: usize,
    pending: usize,
    cancelled: usize,
    redirects: usize,
    cached: usize,
    median_ms: Option<u64>,
    // Indices in this group and side, never request IDs. An even sample
    // count has two contributors, even if the durations happen to match.
    median_at: Vec<usize>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Difference {
    before: Stats,
    after: Stats,
    delta_ms: Option<i64>,
    rank: usize,
    filters: Vec<&'static str>,
}

fn summarize(rows: &[Sample]) -> Option<Stats> {
    let mut stats = Stats {
        total: rows.len(),
        ..Stats::default()
    };
    let mut durations = Vec::new();
    for (index, row) in rows.iter().enumerate() {
        if row.duration_ms > 9_007_199_254_740_991 {
            return None;
        }
        stats.cached += usize::from(row.cached);
        match row.state {
            State::Complete => durations.push((row.duration_ms, index)),
            State::Failed => stats.failed += 1,
            State::Pending => stats.pending += 1,
            State::Cancelled => stats.cancelled += 1,
            State::Redirect => stats.redirects += 1,
        }
    }
    if !durations.is_empty() {
        durations.sort_unstable();
        let n = durations.len();
        let (lo, left) = durations[(n - 1) / 2];
        let (hi, right) = durations[n / 2];
        stats.median_at.push(left);
        if left != right {
            stats.median_at.push(right);
        }
        stats.median_ms = Some(lo + (hi - lo).div_ceil(2));
    }
    Some(stats)
}

impl Comparison {
    pub fn compare(self) -> Option<Vec<Difference>> {
        if self.groups.len() > 600 {
            return None;
        }
        let (mut a, mut b) = (0, 0);
        let mut result = Vec::with_capacity(self.groups.len());
        for group in self.groups {
            a += group.before.len();
            b += group.after.len();
            if a > 300 || b > 300 || (group.before.is_empty() && group.after.is_empty()) {
                return None;
            }
            let before = summarize(&group.before)?;
            let after = summarize(&group.after)?;
            let delta_ms = before
                .median_ms
                .zip(after.median_ms)
                .map(|(old, new)| new as i64 - old as i64);
            let mut filters = Vec::new();
            if after.failed > before.failed {
                filters.push("errors");
            }
            if delta_ms.is_some_and(|ms| ms > 0) {
                filters.push("slower");
            }
            if before.total == 0 {
                filters.push("added");
            }
            if after.total == 0 {
                filters.push("absent");
            }
            result.push(Difference {
                before,
                after,
                delta_ms,
                filters,
                rank: 0,
            });
        }
        // Preserve the wire order to associate each result with its original
        // path in Electron. Stable sorting breaks ties in admission order.
        let mut order: Vec<_> = (0..result.len()).collect();
        order.sort_by_key(|&index| {
            let group = &result[index];
            std::cmp::Reverse((
                group.after.failed.saturating_sub(group.before.failed),
                group.delta_ms.unwrap_or_default(),
            ))
        });
        for (rank, index) in order.into_iter().enumerate() {
            result[index].rank = rank;
        }
        Some(result)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn sample(state: State, duration_ms: u64) -> Sample {
        Sample {
            state,
            duration_ms,
            cached: duration_ms == 0,
        }
    }

    #[test]
    fn ranks_failed_then_slower_groups_stably_and_marks_the_exact_middle_samples() {
        let groups = [true, false, false, true]
            .into_iter()
            .map(|failure| {
                let before = vec![sample(State::Complete, 8)];
                let mut after = vec![
                    sample(State::Pending, 1),
                    sample(State::Complete, 10),
                    sample(State::Complete, 10),
                    sample(State::Complete, 10),
                ];
                if failure {
                    after.push(sample(State::Failed, 999));
                }
                Group { before, after }
            })
            .collect();
        let result = Comparison { groups }.compare().unwrap();
        assert_eq!(
            result.iter().map(|g| g.rank).collect::<Vec<_>>(),
            [0, 2, 3, 1]
        );
        assert_eq!(result[0].filters, ["errors", "slower"]);
        assert_eq!(result[1].filters, ["slower"]);
        assert_eq!(result[0].after.median_at, [2]);
    }

    #[test]
    fn compares_only_successes_and_keeps_a_real_zero() {
        let input = Comparison {
            groups: vec![
                Group {
                    before: vec![
                        sample(State::Complete, 99),
                        sample(State::Failed, 999),
                        sample(State::Complete, 20),
                        sample(State::Pending, 10),
                    ],
                    after: vec![
                        sample(State::Cancelled, 1),
                        sample(State::Redirect, 2),
                        sample(State::Complete, 0),
                    ],
                },
                Group {
                    before: vec![],
                    after: vec![sample(State::Failed, 1200)],
                },
            ],
        };
        let results = input.compare().unwrap();
        assert_eq!(results[0].delta_ms, Some(-60));
        assert_eq!(results[0].before.median_at, [2, 0]);
        assert_eq!(results[0].after.median_at, [2]);
        assert!(results[1].after.median_at.is_empty());
        assert_eq!(results[1].filters, ["errors", "added"]);
        assert_eq!(results[1].rank, 0);
        assert_eq!(results[0].rank, 1);
        assert_eq!(results[0].before.pending, 1);
        assert_eq!(results[0].before.failed, 1);
        assert_eq!(results[0].after.median_ms, Some(0));
        assert_eq!(results[0].after.cached, 1);
        assert_eq!(results[0].after.redirects, 1);
        assert_eq!(results[0].after.cancelled, 1);
        assert_eq!(results[1].delta_ms, None);
        assert_eq!(results[1].after.median_ms, None);
    }

    #[test]
    fn rejects_unsafe_samples_and_caps_each_side_independently() {
        let rows = |n| (0..n).map(|_| sample(State::Complete, 17)).collect();
        let compare = |x, y| {
            Comparison {
                groups: vec![
                    Group {
                        before: rows(x),
                        after: rows(y),
                    },
                    Group {
                        before: rows(1),
                        after: rows(1),
                    },
                ],
            }
            .compare()
        };
        assert!(compare(299, 299).is_some());
        assert!(compare(300, 1).is_none());
        assert!(compare(1, 300).is_none());
        assert!(compare(0, 0).is_none());
        assert!(summarize(&[sample(State::Complete, u64::MAX)]).is_none());
        assert!(serde_json::from_value::<Comparison>(json!({"groups":[{"before":[], "after":[{"state":"failed","durationMs":800,"cached":false,"path":"/private"}]}]})).is_err());
    }
}
