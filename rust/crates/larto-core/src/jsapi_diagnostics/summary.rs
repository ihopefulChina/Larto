//! Summarize an explicitly selected batch in display order (newest first).
//! Group numbers are dense and meaningful only within this one request.
use super::{State, TRACE_LIMIT};
use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Call {
    group: usize,
    state: State,
    #[serde(deserialize_with = "Option::deserialize")]
    duration_ms: Option<u64>,
    callback: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Snapshot {
    calls: Vec<Call>,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Group {
    members: Vec<usize>,
    failed: usize,
    pending: usize,
    interrupted: usize,
    callbacks: usize,
    timed: usize,
    median_ms: Option<u64>,
    p95_ms: Option<u64>,
    longest: Option<usize>,
}

impl Snapshot {
    pub fn summarize(&self) -> Option<Vec<Group>> {
        if self.calls.len() > TRACE_LIMIT {
            return None;
        }
        let mut groups = Vec::new();
        for (i, call) in self.calls.iter().enumerate() {
            if call.group == groups.len() {
                groups.push(Group::default());
            }
            let group = groups.get_mut(call.group)?;
            group.members.push(i);
            match call.state {
                State::Failed => group.failed += 1,
                State::Pending => group.pending += 1,
                State::Interrupted => group.interrupted += 1,
                State::Ok => {}
            }
            if matches!(call.state, State::Pending | State::Interrupted)
                && (call.duration_ms.is_some() || call.callback)
            {
                return None;
            }
            group.callbacks += usize::from(call.callback);
            if let Some(ms) = call.duration_ms {
                if ms >= 1 << 53 {
                    return None;
                }
                // Longest includes failed calls. Retain the newest in a tie.
                if group
                    .longest
                    .is_none_or(|j| self.calls[j].duration_ms < Some(ms))
                {
                    group.longest = Some(i);
                }
            }
        }
        for group in &mut groups {
            let mut successes: Vec<_> = group
                .members
                .iter()
                .map(|&i| &self.calls[i])
                .filter(|call| call.state == State::Ok)
                .filter_map(|call| call.duration_ms)
                .collect();
            let n = successes.len();
            if n != 0 {
                successes.sort_unstable();
                let lo = successes[(n - 1) / 2];
                let hi = successes[n / 2];
                group.timed = n;
                group.median_ms = Some(lo + (hi - lo).div_ceil(2));
                group.p95_ms = Some(successes[(95 * n).div_ceil(100) - 1]);
            }
        }
        Some(groups)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    fn sample(group: usize, state: &str, ms: Option<u64>) -> Value {
        json!({"group":group,"state":state,"durationMs":ms,"callback":false})
    }

    fn analyze(calls: Vec<Value>) -> Option<Vec<Group>> {
        serde_json::from_value::<Snapshot>(json!({"calls":calls}))
            .ok()?
            .summarize()
    }

    #[test]
    fn failure_and_callback_can_coexist_but_do_not_inflate_success_times() {
        let mut failure = sample(0, "failed", Some(40));
        failure["callback"] = json!(true);
        let groups = analyze(vec![
            failure,
            sample(1, "ok", None),
            sample(0, "ok", Some(0)),
            sample(0, "failed", Some(40)),
            sample(0, "ok", Some(11)),
            sample(1, "pending", None),
            sample(1, "interrupted", None),
        ])
        .unwrap();
        assert_eq!(groups[0].members, [0, 2, 3, 4]);
        assert_eq!(
            (groups[0].failed, groups[0].callbacks, groups[0].longest),
            (2, 1, Some(0))
        );
        assert_eq!(
            (groups[0].timed, groups[0].median_ms, groups[0].p95_ms),
            (2, Some(6), Some(11))
        );
        assert_eq!(
            (groups[1].pending, groups[1].interrupted, groups[1].timed),
            (1, 1, 0)
        );
        assert_eq!((groups[1].median_ms, groups[1].longest), (None, None));
    }

    #[test]
    fn nearest_rank_and_safe_integer_boundaries() {
        let mut calls: Vec<_> = (0..TRACE_LIMIT as u64)
            .map(|ms| sample(0, "ok", Some(ms)))
            .collect();
        let groups = analyze(calls.clone()).unwrap();
        assert_eq!(
            (groups[0].median_ms, groups[0].p95_ms),
            (Some(150), Some(284))
        );
        calls.push(sample(0, "ok", None));
        assert!(analyze(calls).is_none());
        let max = (1 << 53) - 1;
        let edge = analyze(vec![
            sample(0, "ok", Some(max)),
            sample(0, "ok", Some(max - 1)),
        ])
        .unwrap();
        assert_eq!(edge[0].median_ms, Some(max));
    }

    #[test]
    fn rejects_identifiers_gaps_and_unfinished_measurements() {
        let mut extra = sample(0, "ok", Some(0));
        extra["method"] = json!("private");
        let mut unfinished = sample(0, "pending", None);
        unfinished["callback"] = json!(true);
        for call in [
            extra,
            unfinished,
            sample(1, "ok", None),
            sample(0, "interrupted", Some(4)),
            sample(0, "ok", Some(1 << 53)),
            json!({"group":0,"state":"ok","callback":false}),
        ] {
            assert!(analyze(vec![call]).is_none());
        }
        assert!(analyze(vec![]).unwrap().is_empty());
    }
}
