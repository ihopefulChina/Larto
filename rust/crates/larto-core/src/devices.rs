use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DevicePlatform {
    Ios,
    Android,
    Pc,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceSpec {
    pub id: String,
    pub name: String,
    pub width: u32,
    pub height: u32,
    pub status_bar_height: u32,
    pub dpr: f64,
    pub platform: DevicePlatform,
    pub system: String,
    pub notch: bool,
    pub home_indicator: bool,
}

fn ios(
    id: &str,
    name: &str,
    width: u32,
    height: u32,
    status_bar_height: u32,
    dpr: f64,
    notch: bool,
    home_indicator: bool,
    system: &str,
) -> DeviceSpec {
    DeviceSpec {
        id: id.into(),
        name: name.into(),
        width,
        height,
        status_bar_height,
        dpr,
        platform: DevicePlatform::Ios,
        system: system.into(),
        notch,
        home_indicator,
    }
}

fn iphone(
    id: &str,
    name: &str,
    width: u32,
    height: u32,
    status_bar_height: u32,
    dpr: f64,
    notch: bool,
    home_indicator: bool,
) -> DeviceSpec {
    ios(
        id,
        name,
        width,
        height,
        status_bar_height,
        dpr,
        notch,
        home_indicator,
        "iOS 14.2.0",
    )
}

pub const DEFAULT_DEVICE_ID: &str = "iphone-17-pro";
pub const DEFAULT_ZOOM: u32 = 100;
pub const ZOOM_LEVELS: [u32; 6] = [50, 75, 85, 100, 125, 150];
pub const SIM_NAV_BAR_HEIGHT: u32 = 44;
pub const SIM_HOME_INDICATOR_HEIGHT: u32 = 20;
pub const SIM_STATUS_BAR_MIN_HEIGHT: u32 = 20;
pub const PC_SIZE_MIN: u32 = 320;
pub const PC_SIZE_MAX: u32 = 2560;
pub const LARK_UA_VERSION: &str = "3.44.0";

/// The catalogue is kept data-compatible with `src/shared/devices.ts`.
pub fn devices() -> Vec<DeviceSpec> {
    vec![
        iphone(
            "iphone-13",
            "iPhone 13/13 Pro/14",
            390,
            844,
            47,
            3.0,
            true,
            true,
        ),
        iphone(
            "iphone-14-pro",
            "iPhone 14 Pro",
            393,
            852,
            54,
            3.0,
            true,
            true,
        ),
        iphone(
            "iphone-14-pro-max",
            "iPhone 14 Pro Max",
            430,
            932,
            54,
            3.0,
            true,
            true,
        ),
        ios(
            "iphone-15",
            "iPhone 15/15 Pro",
            393,
            852,
            54,
            3.0,
            true,
            true,
            "iOS 17.0.0",
        ),
        ios(
            "iphone-15-plus",
            "iPhone 15 Plus/15 Pro Max",
            430,
            932,
            54,
            3.0,
            true,
            true,
            "iOS 17.0.0",
        ),
        ios(
            "iphone-16",
            "iPhone 16",
            393,
            852,
            54,
            3.0,
            true,
            true,
            "iOS 18.0.0",
        ),
        ios(
            "iphone-16-plus",
            "iPhone 16 Plus",
            430,
            932,
            54,
            3.0,
            true,
            true,
            "iOS 18.0.0",
        ),
        ios(
            "iphone-16-pro",
            "iPhone 16 Pro",
            402,
            874,
            59,
            3.0,
            true,
            true,
            "iOS 18.0.0",
        ),
        ios(
            "iphone-17-pro",
            "iPhone 17 Pro",
            402,
            874,
            59,
            3.0,
            true,
            true,
            "iOS 26.0.0",
        ),
        ios(
            "iphone-16-pro-max",
            "iPhone 16 Pro Max/17 Pro Max",
            440,
            956,
            62,
            3.0,
            true,
            true,
            "iOS 18.0.0",
        ),
        ios(
            "iphone-air",
            "iPhone Air",
            420,
            912,
            59,
            3.0,
            true,
            true,
            "iOS 18.0.0",
        ),
        iphone(
            "iphone-13-mini",
            "iPhone 13 mini",
            375,
            812,
            50,
            3.0,
            true,
            true,
        ),
        iphone(
            "iphone-13-pro-max",
            "iPhone 13 Pro Max/14+",
            428,
            926,
            47,
            3.0,
            true,
            true,
        ),
        iphone(
            "iphone-12",
            "iPhone 12/12 Pro",
            390,
            844,
            47,
            3.0,
            true,
            true,
        ),
        iphone(
            "iphone-12-mini",
            "iPhone 12 mini",
            375,
            812,
            50,
            3.0,
            true,
            true,
        ),
        iphone(
            "iphone-12-pro-max",
            "iPhone 12 Pro Max",
            428,
            926,
            47,
            3.0,
            true,
            true,
        ),
        iphone(
            "iphone-x",
            "iPhone X/XS/11 Pro",
            375,
            812,
            44,
            3.0,
            true,
            true,
        ),
        iphone("iphone-11", "iPhone 11/XR", 414, 896, 48, 2.0, true, true),
        iphone(
            "iphone-xs-max",
            "iPhone XS Max/11 Pro Max",
            414,
            896,
            44,
            3.0,
            true,
            true,
        ),
        ios(
            "iphone-8",
            "iPhone 6/6s/7/8/SE",
            375,
            667,
            16,
            2.0,
            false,
            false,
            "iOS 10.0.1",
        ),
        iphone(
            "iphone-8-plus",
            "iPhone 6 +/6s +/7 +/8 +",
            414,
            736,
            16,
            3.0,
            false,
            false,
        ),
        DeviceSpec {
            id: "nexus-5".into(),
            name: "Nexus 5".into(),
            width: 360,
            height: 640,
            status_bar_height: 16,
            dpr: 3.0,
            platform: DevicePlatform::Android,
            system: "Android 10.0.1".into(),
            notch: false,
            home_indicator: false,
        },
        DeviceSpec {
            id: "nexus-5x".into(),
            name: "Nexus 5x".into(),
            width: 411,
            height: 731,
            status_bar_height: 16,
            dpr: 2.6,
            platform: DevicePlatform::Android,
            system: "Android 10.0.1".into(),
            notch: false,
            home_indicator: false,
        },
        DeviceSpec {
            id: "nexus-6".into(),
            name: "Nexus 6".into(),
            width: 412,
            height: 732,
            status_bar_height: 16,
            dpr: 3.5,
            platform: DevicePlatform::Android,
            system: "Android 10.0.1".into(),
            notch: false,
            home_indicator: false,
        },
        ios(
            "ipad-pro",
            "iPad Pro",
            1024,
            1366,
            16,
            2.0,
            false,
            true,
            "iOS 14.2.0",
        ),
        ios(
            "ipad",
            "iPad / iPad mini",
            768,
            1024,
            16,
            2.0,
            false,
            false,
            "iOS 14.2.0",
        ),
        DeviceSpec {
            id: "pc-mac".into(),
            name: "PC".into(),
            width: 900,
            height: 866,
            status_bar_height: 0,
            dpr: 2.0,
            platform: DevicePlatform::Pc,
            system: "Mac OS X 10_15_7".into(),
            notch: false,
            home_indicator: false,
        },
        DeviceSpec {
            id: "pc-windows".into(),
            name: "PC(window)".into(),
            width: 900,
            height: 866,
            status_bar_height: 0,
            dpr: 2.0,
            platform: DevicePlatform::Pc,
            system: "Windows 10".into(),
            notch: false,
            home_indicator: false,
        },
    ]
}

pub fn find_device(id: Option<&str>) -> DeviceSpec {
    devices()
        .into_iter()
        .find(|device| Some(device.id.as_str()) == id)
        .unwrap_or_else(|| {
            devices()
                .into_iter()
                .find(|d| d.id == DEFAULT_DEVICE_ID)
                .unwrap()
        })
}

pub fn zoom_scale(zoom: u32) -> f32 {
    if ZOOM_LEVELS.contains(&zoom) {
        zoom as f32 / 100.0
    } else {
        1.0
    }
}

pub fn css_viewport_from_visual_box(width: f32, height: f32, zoom: u32) -> (u32, u32) {
    let scale = zoom_scale(zoom);
    (
        (width / scale).round().max(1.0) as u32,
        (height / scale).round().max(1.0) as u32,
    )
}

pub fn guest_viewport(device: &DeviceSpec) -> (u32, u32) {
    if device.platform == DevicePlatform::Pc {
        return (device.width, device.height);
    }
    let status = if device.notch {
        device.status_bar_height
    } else {
        SIM_STATUS_BAR_MIN_HEIGHT
    };
    (
        device.width,
        device.height.saturating_sub(status + SIM_NAV_BAR_HEIGHT),
    )
}

pub fn device_corner_radius(device: &DeviceSpec) -> u32 {
    if device.platform == DevicePlatform::Pc {
        8
    } else if device.notch {
        device.status_bar_height
    } else if device.id == "ipad-pro" {
        18
    } else {
        12
    }
}

pub fn status_bar_inset(device: &DeviceSpec) -> u32 {
    if !device.notch {
        14
    } else {
        (device_corner_radius(device) as f32 * 0.48)
            .round()
            .max(20.0) as u32
    }
}

pub fn build_user_agent(device: &DeviceSpec, locale: &str) -> String {
    let lark = format!("Lark/{LARK_UA_VERSION} LarkLocale/{locale}");
    match device.platform {
        DevicePlatform::Ios => {
            let version = device.system.strip_prefix("iOS ").unwrap_or("14.2");
            // Only drop a zero patch. Safari keeps the minor in "26.0".
            let version = version
                .strip_suffix(".0")
                .filter(|prefix| prefix.contains('.'))
                .unwrap_or(version);
            let os = version.replace('.', "_");
            format!("Mozilla/5.0 (iPhone; CPU iPhone OS {os} like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/{version} Mobile/15E148 Safari/604.1 {lark}")
        }
        DevicePlatform::Android => format!("Mozilla/5.0 (Linux; Android 10; {}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/116.0.0.0 Mobile Safari/537.36 {lark}", device.name),
        DevicePlatform::Pc if device.id == "pc-windows" => format!("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/116.0.0.0 Safari/537.36 {lark} Electron/Native"),
        DevicePlatform::Pc => format!("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/116.0.0.0 Safari/537.36 {lark} Electron/Native"),
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceProfile {
    device: DeviceSpec,
    viewport: Viewport,
    user_agents: UserAgents,
}

#[derive(Debug, Serialize)]
struct Viewport {
    width: u32,
    height: u32,
}

#[derive(Debug, Serialize)]
struct UserAgents {
    #[serde(rename = "zh-CN")]
    zh: String,
    #[serde(rename = "en-US")]
    en: String,
}

/// Static inputs for the first navigation, device switches and language changes.
/// PC layout measurements and the live DevTools inspection state stay in Electron.
pub fn profiles() -> Vec<DeviceProfile> {
    devices()
        .into_iter()
        .map(|device| {
            let (width, height) = guest_viewport(&device);
            DeviceProfile {
                viewport: Viewport { width, height },
                user_agents: UserAgents {
                    zh: build_user_agent(&device, "zh_CN"),
                    en: build_user_agent(&device, "en_US"),
                },
                device,
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn catalogue_and_default_are_stable() {
        assert_eq!(devices().len(), 28);
        assert_eq!(find_device(None).id, DEFAULT_DEVICE_ID);
        assert_eq!(guest_viewport(&find_device(Some("iphone-13"))), (390, 753));
    }

    #[test]
    fn zoom_maps_visual_size_back_to_css_size() {
        assert_eq!(css_viewport_from_visual_box(195.0, 376.5, 50), (390, 753));
        assert_eq!(css_viewport_from_visual_box(390.0, 753.0, 100), (390, 753));
    }

    #[test]
    fn user_agent_contains_container_marker() {
        let ua = build_user_agent(&find_device(Some("iphone-13")), "zh_CN");
        assert!(ua.contains("iPhone OS 14_2"));
        assert!(ua.contains("Lark/3.44.0 LarkLocale/zh_CN"));
    }

    #[test]
    fn safari_keeps_minor_versions_and_nonzero_patches() {
        for (id, os, version) in [
            ("iphone-17-pro", "26_0", "26.0"),
            ("iphone-15", "17_0", "17.0"),
            ("iphone-8", "10_0_1", "10.0.1"),
        ] {
            let ua = build_user_agent(&find_device(Some(id)), "en_US");
            assert!(ua.contains(&format!("iPhone OS {os} like")));
            assert!(ua.contains(&format!("Version/{version} Mobile")));
        }
    }
}
