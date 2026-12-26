//! Content sizes in CSS pixels. Native frame insets and display limits are live host data.
use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::devices::{devices, DevicePlatform, DeviceSpec, ZOOM_LEVELS};

/// Physical key chords handled only by the shell and the simulated page.
/// The host selects a platform once. Keystrokes and search text stay local.
pub fn shortcuts() -> BTreeMap<&'static str, BTreeMap<&'static str, Vec<String>>> {
    [
        ("mac", "Meta", "Meta+BracketLeft", "Meta+BracketRight"),
        ("other", "Control", "Alt+ArrowLeft", "Alt+ArrowRight"),
    ]
    .into_iter()
    .map(|(platform, primary, back, forward)| {
        (
            platform,
            BTreeMap::from([
                ("back", vec![back.into()]),
                ("forward", vec![forward.into()]),
                ("quickActions", vec![format!("{primary}+Shift+KeyK")]),
                ("openPreview", vec![format!("{primary}+Shift+KeyP")]),
                ("find", vec![format!("{primary}+KeyF")]),
                ("findNext", vec![format!("{primary}+KeyG"), "F3".into()]),
                (
                    "findPrevious",
                    vec![format!("{primary}+Shift+KeyG"), "Shift+F3".into()],
                ),
            ]),
        )
    })
    .collect()
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowSize {
    width: u32,
    height: u32,
    min_width: u32,
    min_height: u32,
}

const DEFAULT: WindowSize = WindowSize {
    width: 1180,
    height: 845,
    min_width: 909,
    min_height: 640,
};

fn simulator_column(frame: u32) -> u32 {
    crate::settings::SIMULATOR_COLUMN_MIN_W.max(frame + 32)
}

/// One table for both orientations. Each distinct mobile display edge has
/// [minimum canvas pixels, preferred column width] for 1..=100 percent.
/// Integer bounds keep an exact fit from acquiring an extra pixel of scroll.
pub fn fit_steps() -> BTreeMap<u32, Vec<[u32; 2]>> {
    let mut table = BTreeMap::new();
    for device in devices()
        .into_iter()
        .filter(|d| d.platform != DevicePlatform::Pc)
    {
        for edge in [device.width, device.height] {
            table.entry(edge).or_insert_with(|| {
                (1..=100)
                    .map(|percent| {
                        let pixels = (edge * percent).div_ceil(100);
                        [pixels, simulator_column(pixels)]
                    })
                    .collect()
            });
        }
    }
    table
}

fn content_size(device: &DeviceSpec, zoom: u32) -> WindowSize {
    if device.platform == DevicePlatform::Pc {
        return DEFAULT;
    }
    // Match the shell's Math.ceil(dimension * (zoom / 100)), including fractional zoom.
    let scale = f64::from(zoom) / 100.0;
    let scaled = |value| (f64::from(value) * scale).ceil() as u32;
    let column = simulator_column(scaled(device.width));
    WindowSize {
        // Simulator, native sash and minimum DevTools width.
        width: DEFAULT.width.max(column + 10 + 300),
        // Command bar, simulator controls and canvas padding (app.css).
        height: DEFAULT
            .min_height
            .max(52 + 34 + 2 * 12 + scaled(device.height)),
        // The official minimum uses the unscaled device width.
        min_width: DEFAULT.min_width.max(device.width + 70 + 387 + 100),
        min_height: DEFAULT.min_height,
    }
}

/// Precompute the finite set once so a resize never waits on a process.
pub fn sizes() -> BTreeMap<String, BTreeMap<u32, WindowSize>> {
    devices()
        .into_iter()
        .map(|device| {
            let sizes = ZOOM_LEVELS
                .into_iter()
                .map(|zoom| (zoom, content_size(&device, zoom)))
                .collect();
            (device.id, sizes)
        })
        .collect()
}

#[derive(Clone, Copy, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Rect {
    x: i32,
    y: i32,
    width: i32,
    height: i32,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct InspectorPlacement {
    area: Rect,
    previous: Option<Rect>,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectorBounds {
    x: i32,
    y: i32,
    width: i32,
    height: i32,
    min_width: i32,
    min_height: i32,
}

/// Display work areas are in device-independent pixels and may be left of
/// or above the primary display. Keep the entire frame inside the new area.
pub fn inspector_bounds(input: InspectorPlacement) -> Option<InspectorBounds> {
    let InspectorPlacement { area, previous } = input;
    let axis = |origin: i32,
                length: i32,
                old: Option<(i32, i32)>,
                default_size: i32,
                minimum: i32,
                right: bool| {
        if length <= 0 {
            return None;
        }
        let end = origin.checked_add(length)?;
        let min = length.min(minimum);
        let (position, size) = match old {
            Some((_, size)) if size <= 0 => return None,
            Some((position, size)) => {
                let size = size.clamp(min, length);
                (position.clamp(origin, end - size), size)
            }
            None => {
                let size = default_size.min(length);
                (
                    if right {
                        end - size
                    } else {
                        origin + (length - size) / 2
                    },
                    size,
                )
            }
        };
        Some((position, size, min))
    };
    let (x, width, min_width) = axis(
        area.x,
        area.width,
        previous.map(|r| (r.x, r.width)),
        960,
        460,
        true,
    )?;
    let (y, height, min_height) = axis(
        area.y,
        area.height,
        previous.map(|r| (r.y, r.height)),
        760,
        320,
        false,
    )?;
    Some(InspectorBounds {
        x,
        y,
        width,
        height,
        min_width,
        min_height,
    })
}

#[cfg(test)]
mod tests {
    #[test]
    fn inspector_resizes_to_the_available_display_including_negative_origins() {
        let area = Rect {
            x: -1200,
            y: -25,
            width: 1200,
            height: 811,
        };
        let plan = |area, previous| inspector_bounds(InspectorPlacement { area, previous });
        assert_eq!(
            plan(area, None).unwrap(),
            InspectorBounds {
                x: -960,
                y: 0,
                width: 960,
                height: 760,
                min_width: 460,
                min_height: 320
            }
        );
        let old = Rect {
            x: 2500,
            y: -1000,
            width: 20,
            height: 1500,
        };
        assert_eq!(
            plan(area, Some(old)).unwrap(),
            InspectorBounds {
                x: -460,
                y: -25,
                width: 460,
                height: 811,
                min_width: 460,
                min_height: 320
            }
        );
        let tiny = Rect {
            x: 0,
            y: 40,
            width: 245,
            height: 220,
        };
        assert_eq!(
            plan(tiny, Some(old)).unwrap(),
            InspectorBounds {
                x: 0,
                y: 40,
                width: 245,
                height: 220,
                min_width: 245,
                min_height: 220
            }
        );
        assert!(plan(
            Rect {
                x: i32::MAX,
                ..area
            },
            None
        )
        .is_none());
        assert!(plan(area, Some(Rect { height: 0, ..old })).is_none());
    }

    use super::*;

    #[test]
    fn fit_steps_bound_every_mobile_frame_in_both_orientations() {
        let table = fit_steps();
        for d in devices()
            .into_iter()
            .filter(|d| d.platform != DevicePlatform::Pc)
        {
            for edge in [d.width, d.height] {
                assert_eq!(table[&edge].len(), 100);
                for (i, [size, column]) in table[&edge].iter().copied().enumerate() {
                    let needed = edge * (i as u32 + 1);
                    assert!((size - 1) * 100 < needed && size * 100 >= needed);
                    assert_eq!(column, 410.max(size + 32));
                }
            }
        }
        assert_eq!(table[&1366][29], [410, 442]);
        assert_eq!(table[&1366][37], [520, 552]);
        assert_eq!(table[&1024][37], [390, 422]);
        assert!(!table.contains_key(&900));
    }

    #[test]
    fn window_sizes_cover_all_presets_and_pc_ignores_zoom() {
        let table = sizes();
        assert_eq!(table.len(), 28);
        for device in devices() {
            let row = &table[&device.id];
            assert_eq!(row.len(), ZOOM_LEVELS.len());
            for zoom in ZOOM_LEVELS {
                let size = row[&zoom];
                assert_eq!(size.min_height, 640);
                if device.platform == DevicePlatform::Pc {
                    assert_eq!(size, DEFAULT);
                }
            }
        }
    }

    #[test]
    fn window_sizes_round_up_and_keep_minimum_width_independent_of_zoom() {
        let table = sizes();
        let phone = &table["iphone-17-pro"];
        assert_eq!(phone[&50].height, 640);
        assert_eq!(phone[&85].height, 853);
        assert_eq!(phone[&125].height, 1203);
        assert_eq!(phone[&100].min_width, 959);
        let tablet = &table["ipad-pro"];
        assert_eq!(tablet[&50].width, 1180);
        assert_eq!(tablet[&50].min_width, 1581);
        assert_eq!(tablet[&150].min_width, 1581);
        assert_eq!(tablet[&150].width, 1878);
        assert_eq!(tablet[&150].height, 2159);
    }
}
