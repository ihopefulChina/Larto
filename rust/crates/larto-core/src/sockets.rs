//! WebSocket analysis consumes only bounded local connection slots, elapsed
//! milliseconds and payload lengths. No addresses, frame bodies or headers.
use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Traffic {
    connections: usize,
    frames: Vec<Frame>,
    filter: Option<Filter>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Frame {
    slot: usize,
    offset_ms: u64,
    sent: bool,
    bytes: u32,
}

#[derive(Serialize, Default, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
struct Stream {
    sent: usize,
    received: usize,
    sent_bytes: u64,
    received_bytes: u64,
    longest_gap_ms: Option<u64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
enum Direction {
    All,
    Sent,
    Received,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
enum Kind {
    All,
    Text,
    Binary,
    Control,
}

// Text matching stays in the host. Only a Boolean per retained frame crosses
// the RPC boundary, so an arbitrary user query cannot become sidecar input.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Filter {
    direction: Direction,
    kind: Kind,
    min_bytes: u32,
    opcodes: Vec<u8>,
    eligible: Vec<bool>,
}

impl Filter {
    fn accepts(&self, i: usize, frame: &Frame) -> bool {
        let opcode = self.opcodes[i];
        let direction = match self.direction {
            Direction::All => true,
            Direction::Sent => frame.sent,
            Direction::Received => !frame.sent,
        };
        let kind = match self.kind {
            Kind::All => true,
            Kind::Text => opcode == 1,
            Kind::Binary => opcode == 2,
            Kind::Control => opcode >= 8,
        };
        direction && kind && frame.bytes >= self.min_bytes && self.eligible[i]
    }
}

#[derive(Default, Clone, Serialize, Debug, PartialEq)]
struct Matches {
    rows: Vec<usize>,
    bytes: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Analysis {
    streams: Vec<Stream>,
    gaps_ms: Vec<Option<u64>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    selection: Option<Vec<Matches>>,
}

impl Traffic {
    pub fn analyze(self) -> Option<Analysis> {
        if self.connections > 32 || self.frames.len() > 300 {
            return None;
        }
        let mut selection = if let Some(filter) = &self.filter {
            if filter.opcodes.len() != self.frames.len()
                || filter.eligible.len() != self.frames.len()
                || filter.opcodes.iter().any(|op| *op > 15)
            {
                return None;
            }
            Some(vec![Matches::default(); self.connections])
        } else {
            None
        };
        let mut streams = vec![Stream::default(); self.connections];
        let mut previous = vec![None; self.connections];
        let mut gaps_ms = Vec::with_capacity(self.frames.len());
        for (i, frame) in self.frames.into_iter().enumerate() {
            if frame.offset_ms > 9_007_199_254_740_991 {
                return None;
            }
            let stream = streams.get_mut(frame.slot)?;
            if let (Some(filter), Some(results)) = (&self.filter, &mut selection) {
                if filter.accepts(i, &frame) {
                    let group = &mut results[frame.slot];
                    group.rows.push(i);
                    group.bytes += u64::from(frame.bytes);
                }
            }
            let gap = match previous[frame.slot].replace(frame.offset_ms) {
                Some(last) => Some(frame.offset_ms.checked_sub(last)?),
                None => None,
            };
            stream.longest_gap_ms = stream.longest_gap_ms.max(gap);
            gaps_ms.push(gap);
            if frame.sent {
                stream.sent += 1;
                stream.sent_bytes += u64::from(frame.bytes);
            } else {
                stream.received += 1;
                stream.received_bytes += u64::from(frame.bytes);
            }
        }
        Some(Analysis {
            streams,
            gaps_ms,
            selection,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn message(slot: usize, offset_ms: u64, sent: bool) -> Frame {
        Frame {
            slot,
            offset_ms,
            sent,
            bytes: u32::MAX,
        }
    }

    #[test]
    fn filter_preserves_the_original_gaps_and_connection_slots() {
        let mut filter = Filter {
            direction: Direction::Received,
            kind: Kind::Text,
            min_bytes: 8,
            opcodes: vec![1, 1, 1, 2, 1, 1, 1],
            eligible: vec![true, true, true, true, false, true, true],
        };
        let make = |filter| Traffic {
            connections: 2,
            frames: vec![
                message(0, 1, false),
                message(1, 12, false),
                message(0, 60, true),
                message(1, 19, false),
                message(0, 75, false),
                message(0, 80, false),
                Frame {
                    slot: 1,
                    offset_ms: 20,
                    sent: false,
                    bytes: 7,
                },
            ],
            filter: Some(filter),
        };
        let result = make(filter).analyze().unwrap();
        let matches = result.selection.unwrap();
        assert_eq!(matches[0].rows, vec![0, 5]);
        assert_eq!(matches[0].bytes, 2 * u64::from(u32::MAX));
        assert_eq!(matches[1].rows, vec![1]);
        assert_eq!(result.gaps_ms[5], Some(5));
        filter = Filter {
            direction: Direction::All,
            kind: Kind::All,
            min_bytes: 0,
            opcodes: vec![1; 7],
            eligible: vec![true; 6],
        };
        assert!(make(filter).analyze().is_none());
    }

    #[test]
    fn gaps_belong_to_the_connection_even_when_messages_interleave() {
        let analysis = Traffic {
            filter: None,
            connections: 3,
            frames: vec![
                message(1, 4, false),
                message(0, 2, true),
                message(1, 4, false),
                message(0, 82, false),
                message(0, 97, true),
            ],
        }
        .analyze()
        .unwrap();
        assert_eq!(
            analysis.gaps_ms,
            vec![None, None, Some(0), Some(80), Some(15)]
        );
        assert_eq!(analysis.streams[1].longest_gap_ms, Some(0));
        assert_eq!(analysis.streams[0].longest_gap_ms, Some(80));
        assert_eq!(analysis.streams[0].sent_bytes, 2 * u64::from(u32::MAX));
        assert_eq!(analysis.streams[1].received, 2);
        assert_eq!(analysis.streams[2], Stream::default());
    }

    #[test]
    fn rejects_bad_slot_clocks_and_unbounded_work() {
        for frames in [
            vec![message(1, 0, true)],
            vec![message(0, 3, true), message(0, 2, true)],
            vec![message(0, 1 << 53, false)],
            (0..301).map(|i| message(0, i, true)).collect(),
        ] {
            assert!(Traffic {
                filter: None,
                connections: 1,
                frames
            }
            .analyze()
            .is_none());
        }
        assert!(Traffic {
            filter: None,
            connections: 33,
            frames: vec![]
        }
        .analyze()
        .is_none());
    }
}
