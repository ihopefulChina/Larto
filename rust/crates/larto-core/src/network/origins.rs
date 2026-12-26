//! One frozen report, partitioned by the shell. Only relative times and
//! request states cross the boundary. Indices are local to each group.
use super::State;
use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Batch {
    groups: Vec<Vec<Sample>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Sample {
    pub(super) offset_ms: u64,
    pub(super) duration_ms: u64,
    pub(super) state: State,
}

#[derive(Serialize, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Stats {
    busy_ms: u64,
    failed: usize,
    pending: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    first_failure: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    longest: Option<usize>,
}

impl Batch {
    pub fn analyze(self) -> Option<Vec<Stats>> {
        let mut remaining = 300usize;
        self.groups
            .iter()
            .map(|group| {
                remaining = remaining.checked_sub(group.len())?;
                summarize(group)
            })
            .collect()
    }
}

// The shell sorts by start, then local display ID. Count the union of
// half-open intervals, including time already spent on unfinished requests.
fn summarize(group: &[Sample]) -> Option<Stats> {
    let mut previous = group.first()?.offset_ms;
    let mut through = 0;
    let mut result = Stats::default();
    for (i, row) in group.iter().enumerate() {
        let end = row.offset_ms.checked_add(row.duration_ms)?;
        if row.offset_ms < previous || end > (1u64 << 53) - 1 {
            return None;
        }
        previous = row.offset_ms;
        result.busy_ms += end.saturating_sub(through.max(row.offset_ms));
        through = through.max(end);
        match row.state {
            State::Failed => {
                result.failed += 1;
                result.first_failure.get_or_insert(i);
            }
            State::Pending => {
                result.pending += 1;
                continue;
            }
            State::Cancelled => continue,
            _ => {}
        }
        if result
            .longest
            .is_none_or(|j| row.duration_ms > group[j].duration_ms)
        {
            result.longest = Some(i);
        }
    }
    Some(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn sample(offset_ms: u64, duration_ms: u64, state: State) -> Sample {
        Sample {
            offset_ms,
            duration_ms,
            state,
        }
    }

    #[test]
    fn counts_overlapping_time_once_and_ignores_gaps() {
        let result = summarize(&[
            sample(10, 20, State::Failed),
            sample(10, 3, State::Complete),
            sample(20, 20, State::Redirect),
            sample(40, 0, State::Failed),
            sample(50, 30, State::Cancelled),
            sample(60, 50, State::Pending),
        ]);
        assert_eq!(
            result,
            Some(Stats {
                busy_ms: 90,
                failed: 2,
                pending: 1,
                first_failure: Some(0),
                longest: Some(0)
            })
        );
        assert_eq!(
            summarize(&[sample(7, 0, State::Pending)]),
            Some(Stats {
                pending: 1,
                ..Default::default()
            })
        );
    }

    #[test]
    fn rejects_out_of_order_unsafe_and_oversized_batches() {
        assert!(summarize(&[]).is_none());
        assert!(summarize(&[sample(1, 0, State::Failed), sample(0, 1, State::Complete)]).is_none());
        assert!(summarize(&[sample(u64::MAX, 2, State::Complete)]).is_none());
        assert!(summarize(&[sample((1 << 53) - 1, 1, State::Complete)]).is_none());
        let batch = |n| Batch {
            groups: (0..n).map(|_| vec![sample(0, 1, State::Failed)]).collect(),
        };
        assert_eq!(batch(300).analyze().unwrap().len(), 300);
        assert!(batch(301).analyze().is_none());
    }
}
