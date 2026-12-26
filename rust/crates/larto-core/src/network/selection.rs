//! A single display selection. Never accept hosts, paths, query text or request IDs.
use super::{origins::Sample, sweep, PeakWindow, State, Timeline};
use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Selection {
    rows: Vec<Sample>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Stats {
    timeline: Timeline,
    peaks: Vec<PeakWindow>,
    failed: usize,
    pending: usize,
    complete: usize,
    median_ms: Option<u64>,
    p95_ms: Option<u64>,
}

impl Selection {
    pub fn analyze(self) -> Option<Stats> {
        if self.rows.len() > 300 {
            return None;
        }
        let mut completed = Vec::new();
        let mut failed = 0;
        let mut pending = 0;
        for row in &self.rows {
            if row.offset_ms.checked_add(row.duration_ms)? >= 1 << 53 {
                return None;
            }
            match row.state {
                State::Complete => completed.push(row.duration_ms),
                State::Failed => failed += 1,
                State::Pending => pending += 1,
                State::Cancelled | State::Redirect => {}
            }
        }
        let (timeline, peaks, _) =
            sweep(self.rows.iter().map(|row| (row.offset_ms, row.duration_ms)));
        completed.sort_unstable();
        let complete = completed.len();
        let (median_ms, p95_ms) = if complete == 0 {
            (None, None)
        } else {
            let a = completed[(complete - 1) / 2];
            let b = completed[complete / 2];
            // Median rounded up, as in network.compare. P95 is nearest rank.
            (
                Some(a + (b - a).div_ceil(2)),
                Some(completed[(95 * complete).div_ceil(100) - 1]),
            )
        };
        Some(Stats {
            timeline,
            peaks,
            failed,
            pending,
            complete,
            median_ms,
            p95_ms,
        })
    }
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
    fn preserves_peak_offsets_and_rebases_span_even_for_rows_sorted_by_duration() {
        let data = Selection {
            rows: vec![
                sample(105, 20, State::Pending),
                sample(100, 10, State::Complete),
                sample(130, 9, State::Complete),
                sample(110, 3, State::Failed),
                sample(125, 0, State::Cancelled),
            ],
        }
        .analyze()
        .unwrap();
        assert_eq!(
            data.timeline,
            Timeline {
                busy_ms: 34,
                span_ms: 39,
                peak: 2
            }
        );
        assert_eq!(
            data.peaks,
            vec![
                PeakWindow {
                    offset_ms: 105,
                    duration_ms: 5
                },
                PeakWindow {
                    offset_ms: 110,
                    duration_ms: 3
                }
            ]
        );
        assert_eq!((data.complete, data.pending, data.failed), (2, 1, 1));
        assert_eq!((data.median_ms, data.p95_ms), (Some(10), Some(10)));
    }

    #[test]
    fn latency_excludes_redirects_cancellations_and_failures() {
        let data = Selection {
            rows: vec![
                sample(1, 1, State::Failed),
                sample(2, 3, State::Redirect),
                sample(9, 5, State::Cancelled),
            ],
        }
        .analyze()
        .unwrap();
        assert_eq!((data.median_ms, data.p95_ms), (None, None));
        assert_eq!((data.timeline.busy_ms, data.timeline.peak), (9, 1));
        let data = Selection {
            rows: (1..=20).map(|i| sample(0, i, State::Complete)).collect(),
        }
        .analyze()
        .unwrap();
        assert_eq!((data.median_ms, data.p95_ms), (Some(11), Some(19)));
        assert_eq!(
            Selection { rows: vec![] }.analyze().unwrap().timeline,
            Timeline::default()
        );
    }

    #[test]
    fn rejects_excessive_rows_and_invalid_clock_values() {
        assert!(Selection {
            rows: (0..301).map(|i| sample(i, 0, State::Failed)).collect()
        }
        .analyze()
        .is_none());
        for offset in [(1 << 53) - 1, u64::MAX] {
            assert!(Selection {
                rows: vec![sample(offset, 1, State::Failed)]
            }
            .analyze()
            .is_none());
        }
    }
}
