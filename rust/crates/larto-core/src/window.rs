//! Content sizes in CSS pixels. Native frame insets and display limits are live host data.
use std::collections::BTreeMap;

use serde::Serialize;

use crate::devices::{devices, DevicePlatform, DeviceSpec, ZOOM_LEVELS};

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

fn content_size(device: &DeviceSpec, zoom: u32) -> WindowSize {
    if device.platform == DevicePlatform::Pc {
        return DEFAULT;
    }
    // Match the shell's Math.ceil(dimension * (zoom / 100)), including fractional zoom.
    let scale = f64::from(zoom) / 100.0;
    let scaled = |value| (f64::from(value) * scale).ceil() as u32;
    let column = 410.max(scaled(device.width) + 32);
    WindowSize {
        width: DEFAULT.width.max(column + 300),
        height: DEFAULT.min_height.max(40 + 20 + 20 + scaled(device.height)),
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

#[cfg(test)]
mod tests {
    use super::*;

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
        assert_eq!(phone[&85].height, 823);
        assert_eq!(phone[&125].height, 1173);
        assert_eq!(phone[&100].min_width, 959);
        let tablet = &table["ipad-pro"];
        assert_eq!(tablet[&50].width, 1180);
        assert_eq!(tablet[&50].min_width, 1581);
        assert_eq!(tablet[&150].min_width, 1581);
        assert_eq!(tablet[&150].width, 1868);
        assert_eq!(tablet[&150].height, 2129);
    }
}
