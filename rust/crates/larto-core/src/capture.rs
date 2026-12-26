//! Plan bounded screenshot tiles. Pixel data and page identities stay in Electron.
use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Size {
    width: u32,
    height: u32,
}

#[derive(Deserialize)]
#[serde(tag = "mode", rename_all = "lowercase", deny_unknown_fields)]
pub enum Request {
    Viewport {
        size: Size,
    },
    Full {
        size: Size,
        viewport: Size,
        surface: Size,
    },
}

#[derive(Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Tile {
    x: u32,
    y: u32,
    width: u32,
    height: u32,
}

#[derive(Serialize, Default)]
pub struct Plan {
    density: u32,
    tiles: Vec<Tile>,
}

impl Request {
    /// An empty plan means the output exceeds the memory or CDP round-trip budget.
    pub fn plan(&self) -> Plan {
        let (size, viewport, surface) = match self {
            Self::Viewport { size } => (size, size, size),
            Self::Full {
                size,
                viewport,
                surface,
            } => (size, viewport, surface),
        };
        let (w, h) = (size.width, size.height);
        let (vw, vh) = (
            viewport.width.min(surface.width),
            viewport.height.min(surface.height),
        );
        if w == 0
            || h == 0
            || vw == 0
            || vh == 0
            || w.max(h) > 16384
            || w * h > 12_000_000
            || w.div_ceil(vw) * h.div_ceil(vh) > 48
        {
            return Plan::default();
        }
        // Electron embeds an out-of-process surface. Capturing beyond its
        // bounds in one call can silently repeat the first screen. Balance
        // the tiles so the last one is never a single-pixel strip.
        let density = if matches!(self, Self::Full { .. })
            && w.max(h) <= 8192
            && w * h <= 3_000_000
            && surface.width / 2 >= vw
            && surface.height / 2 >= vh
        {
            2
        } else {
            1
        };
        let dx = w.div_ceil(w.div_ceil(vw));
        let dy = h.div_ceil(h.div_ceil(vh));
        let mut result = Vec::new();
        for y in (0..h).step_by(dy as usize) {
            for x in (0..w).step_by(dx as usize) {
                result.push(Tile {
                    x,
                    y,
                    width: dx.min(w - x),
                    height: dy.min(h - y),
                });
            }
        }
        Plan {
            density,
            tiles: result,
        }
    }
}

/// Content and dock are window-relative DIPs. Surface and panel are physical
/// pixels from two independent compositor layers, rounded separately.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Workspace {
    content: Size,
    surface: Size,
    bounds: Tile,
    panel: Size,
}

impl Workspace {
    pub fn placement(&self) -> Option<Tile> {
        let valid = |s: &Size| {
            (1..=16384).contains(&s.width)
                && (1..=16384).contains(&s.height)
                && s.width * s.height <= 12_000_000
        };
        if !valid(&self.content) || !valid(&self.surface) || !valid(&self.panel) {
            return None;
        }
        // Round both edges relative to the shell. A panel-derived scale
        // moves the top or left edge on fractional-scale monitors.
        let axis = |start: u32, length: u32, dip: u32, px: u32, actual: u32| {
            let end = start.checked_add(length)?;
            if end > dip {
                return None;
            }
            let project = |v| (v * px + dip / 2) / dip;
            let origin = project(start);
            let span = project(end) - origin;
            // A larger discrepancy indicates a stale frame during resize.
            (span > 0 && span.abs_diff(actual) <= 2).then_some((origin, span))
        };
        let b = &self.bounds;
        let (x, width) = axis(
            b.x,
            b.width,
            self.content.width,
            self.surface.width,
            self.panel.width,
        )?;
        let (y, height) = axis(
            b.y,
            b.height,
            self.content.height,
            self.surface.height,
            self.panel.height,
        )?;
        Some(Tile {
            x,
            y,
            width,
            height,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn workspace_uses_the_shell_for_both_edges_and_rejects_stale_layers() {
        let mut frame = Workspace {
            content: Size {
                width: 1180,
                height: 984,
            },
            surface: Size {
                width: 1475,
                height: 1230,
            },
            bounds: Tile {
                x: 443,
                y: 86,
                width: 737,
                height: 898,
            },
            panel: Size {
                width: 921,
                height: 1123,
            },
        };
        assert_eq!(
            frame.placement(),
            Some(Tile {
                x: 554,
                y: 108,
                width: 921,
                height: 1122
            })
        );
        frame.panel.height = 1130;
        assert_eq!(frame.placement(), None);
        frame.panel.height = 1123;
        for bad in [444, u32::MAX] {
            frame.bounds.x = bad;
            assert_eq!(frame.placement(), None);
        }
        frame.bounds.x = 443;
        frame.content.width = 0;
        assert_eq!(frame.placement(), None);
        frame.content.width = 1180;
        frame.surface.height = u32::MAX;
        assert_eq!(frame.placement(), None);
    }

    #[test]
    fn capture_covers_both_axes_without_overlap_or_overshoot() {
        let plan = Request::Full {
            surface: Size {
                width: 780,
                height: 1506,
            },
            size: Size {
                width: 391,
                height: 2200,
            },
            viewport: Size {
                width: 390,
                height: 753,
            },
        }
        .plan();
        assert_eq!(plan.density, 2);
        let tiles = plan.tiles;
        assert_eq!(tiles.len(), 6);
        assert_eq!(
            tiles[5],
            Tile {
                x: 196,
                y: 1468,
                width: 195,
                height: 732
            }
        );
        assert_eq!(
            tiles.iter().map(|t| t.width * t.height).sum::<u32>(),
            391 * 2200
        );
    }

    #[test]
    fn capture_bounds_area_and_calls_before_allocating() {
        for (width, height) in [(0, 1), (1, 16385), (4000, 3001), (u32::MAX, u32::MAX)] {
            assert!(Request::Viewport {
                size: Size { width, height }
            }
            .plan()
            .tiles
            .is_empty());
        }
        let full = |height| {
            Request::Full {
                surface: Size {
                    width: 100,
                    height: 100,
                },
                size: Size { width: 100, height },
                viewport: Size {
                    width: 100,
                    height: 100,
                },
            }
            .plan()
            .tiles
        };
        assert_eq!(full(4800).len(), 48);
        assert!(full(4801).is_empty());
    }
}
