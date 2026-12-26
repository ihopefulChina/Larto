//! The navigation clock is relative to this document. Content paint is a
//! separate milestone: a streaming page can paint before the response ends,
//! and a small page can finish loading before Chromium presents a frame.
use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Navigation {
    request: u64,
    response: u64,
    received: u64,
    dom: u64,
    load: u64,
    paint: Option<u64>,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Breakdown {
    intervals_ms: [u64; 5],
    longest: Option<usize>,
    to_paint_ms: Option<u64>,
}

impl Navigation {
    pub fn analyze(self) -> Option<Breakdown> {
        const MAX_MS: u64 = 9_007_199_254_740_991;
        if self.load > MAX_MS
            || self
                .paint
                .is_some_and(|ms| ms > MAX_MS || ms < self.response)
        {
            return None;
        }
        let mut intervals_ms = [0; 5];
        let mut longest = None;
        let mut peak = 0;
        let mut last = 0;
        for (i, mark) in [
            self.request,
            self.response,
            self.received,
            self.dom,
            self.load,
        ]
        .into_iter()
        .enumerate()
        {
            let elapsed = mark.checked_sub(last)?;
            intervals_ms[i] = elapsed;
            if elapsed > peak {
                longest = Some(i);
                peak = elapsed;
            }
            last = mark;
        }
        Some(Breakdown {
            intervals_ms,
            longest,
            to_paint_ms: self.paint.map(|ms| ms - self.response),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn sample() -> Navigation {
        Navigation {
            request: 4,
            response: 34,
            received: 110,
            dom: 186,
            load: 220,
            paint: Some(65),
        }
    }
    #[test]
    fn navigation_and_paint_use_independent_clocks_relative_to_start() {
        assert_eq!(
            sample().analyze(),
            Some(Breakdown {
                intervals_ms: [4, 30, 76, 76, 34],
                longest: Some(2),
                to_paint_ms: Some(31)
            })
        );
        assert_eq!(
            Navigation {
                paint: Some(250),
                ..sample()
            }
            .analyze()
            .unwrap()
            .to_paint_ms,
            Some(216)
        );
        let instant = Navigation {
            request: 0,
            response: 0,
            received: 0,
            dom: 0,
            load: 0,
            paint: None,
        };
        assert_eq!(
            instant.analyze(),
            Some(Breakdown {
                intervals_ms: [0; 5],
                longest: None,
                to_paint_ms: None
            })
        );
    }
    #[test]
    fn rejects_inverted_or_out_of_range_timing() {
        for bad in [
            Navigation {
                request: 70,
                ..sample()
            },
            Navigation {
                paint: Some(5),
                ..sample()
            },
            Navigation {
                load: 165,
                ..sample()
            },
            Navigation {
                dom: 70,
                ..sample()
            },
            Navigation {
                load: u64::MAX,
                ..sample()
            },
        ] {
            assert!(bad.analyze().is_none());
        }
    }
}
