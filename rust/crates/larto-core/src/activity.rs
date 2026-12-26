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

impl Snapshot {
    pub fn analyze(&self) -> Option<Timeline> {
        if self.events.len() > LIMITS.iter().sum::<usize>() {
            return None;
        }
        let mut left = LIMITS;
        for event in &self.events {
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
