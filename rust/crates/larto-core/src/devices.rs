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
    if (1..=150).contains(&zoom) {
        zoom as f32 / 100.0
    } else {
        1.0
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FitCanvas {
    pub device_id: String,
    pub width: u32,
    pub height: u32,
}

/// Prefer the manual stops. If even the smallest one clips a tablet, use the
/// largest whole percentage that fits. These are display pixels, not a CDP viewport.
pub fn fit_zoom(canvas: FitCanvas) -> Option<u32> {
    let device = devices()
        .into_iter()
        .find(|d| d.id == canvas.device_id && d.platform != DevicePlatform::Pc)?;
    fit_dimensions(canvas.width, canvas.height, &device)
}

fn fit_dimensions(width: u32, height: u32, device: &DeviceSpec) -> Option<u32> {
    let capacity = (u64::from(width) * 100 / u64::from(device.width))
        .min(u64::from(height) * 100 / u64::from(device.height))
        .min(100) as u32;
    if capacity == 0 {
        return None;
    }
    Some(
        ZOOM_LEVELS
            .into_iter()
            .rev()
            .find(|&z| z <= capacity)
            .unwrap_or(capacity),
    )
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
    devices().into_iter().map(profile).collect()
}

fn profile(device: DeviceSpec) -> DeviceProfile {
    let (width, height) = guest_viewport(&device);
    DeviceProfile {
        viewport: Viewport { width, height },
        user_agents: UserAgents {
            zh: build_user_agent(&device, "zh_CN"),
            en: build_user_agent(&device, "en_US"),
        },
        device,
    }
}

/// A local label is never a model string. In particular it must not change
/// Android UA sniffing or introduce untrusted data into an HTTP header.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CustomDevice {
    pub id: String,
    pub base_id: String,
    pub name: String,
    pub width: u32,
    pub height: u32,
    pub dpr: f64,
}

impl CustomDevice {
    fn resolve(&self, presets: &[DeviceSpec]) -> Option<DeviceSpec> {
        let suffix = self.id.strip_prefix("custom-")?;
        if suffix.len() != 32
            || !suffix
                .bytes()
                .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
            || self.name.is_empty()
            || self.name.trim() != self.name
            || self.name.encode_utf16().count() > 32
            || self.name.chars().any(char::is_control)
            || !(240..=2048).contains(&self.width)
            || !(320..=2560).contains(&self.height)
            || self.width > self.height
            || !(1.0..=4.0).contains(&self.dpr)
            || (self.dpr * 1000.0).round() / 1000.0 != self.dpr
        {
            return None;
        }
        let base = presets
            .iter()
            .find(|p| p.id == self.base_id && p.platform != DevicePlatform::Pc)?;
        Some(DeviceSpec {
            width: self.width,
            height: self.height,
            dpr: self.dpr,
            ..base.clone()
        })
    }
    pub fn fit(&self, width: u32, height: u32) -> Option<u32> {
        fit_dimensions(width, height, &self.resolve(&devices())?)
    }
}

pub fn custom_devices(input: &serde_json::Value) -> Vec<CustomDevice> {
    let presets = devices();
    let mut records: Vec<CustomDevice> = Vec::new();
    for entry in input.as_array().into_iter().flatten() {
        let Ok(row) = serde_json::from_value::<CustomDevice>(entry.clone()) else {
            continue;
        };
        if row.resolve(&presets).is_some()
            && !records.iter().any(|p| p.id == row.id || p.name == row.name)
        {
            records.push(row);
            if records.len() == 20 {
                break;
            }
        }
    }
    records
}

pub fn custom_profiles(records: &[CustomDevice]) -> Option<Vec<serde_json::Value>> {
    let presets = devices();
    records
        .iter()
        .map(|record| {
            let base = record.resolve(&presets)?;
            let mut profile = serde_json::to_value(profile(base)).ok()?;
            let d = &mut profile["device"];
            d["baseId"] = record.base_id.clone().into();
            d["id"] = record.id.clone().into();
            d["name"] = record.name.clone().into();
            Some(profile)
        })
        .collect()
}

/// Only the phone web container supports orientation locks. The simulated
/// device can still turn on a tablet. Desktop uses the resizable viewport.
pub fn orientations() -> serde_json::Value {
    use serde_json::json;
    let mut table = serde_json::Map::new();
    for d in devices()
        .into_iter()
        .filter(|d| d.platform != DevicePlatform::Pc)
    {
        let phone = !d.id.starts_with("ipad");
        let iphone = phone && d.platform == DevicePlatform::Ios;
        let status = if iphone { 0 } else { SIM_STATUS_BAR_MIN_HEIGHT };
        // Use the portrait notch clearance on both sides in landscape.
        let side = if d.notch { d.status_bar_height } else { 0 };
        let locks = if phone {
            json!({"portrait":false,"landscape":true,"default":if iphone {Some(false)} else {None}})
        } else {
            json!({"portrait":null,"landscape":null,"default":null})
        };
        table.insert(
            d.id,
            json!({
                "width":d.height, "height":d.width, "sideInset":side,
                "viewport":{"width":d.height,"height":d.width-status-SIM_NAV_BAR_HEIGHT},
                "locks":locks,
                "sdk":phone.then(||json!({"portrait":0,"clockwise":90,"counterclockwise":270}))
            }),
        );
    }
    table.into()
}

/// Static H5 screen coordinates. The webview starts below the two bars, but
/// extends *behind* the home indicator. PC dimensions are replaced on resize.
pub fn system_info() -> serde_json::Value {
    use serde_json::json;
    let mut table = serde_json::Map::new();
    for device in devices() {
        let (width, height) = guest_viewport(&device);
        let pc = device.platform == DevicePlatform::Pc;
        let (platform, brand) = match device.platform {
            DevicePlatform::Ios => ("ios", "Apple"),
            DevicePlatform::Android => ("android", "Google"),
            DevicePlatform::Pc if device.id == "pc-windows" => ("windows_nt", "PC"),
            DevicePlatform::Pc => ("darwin", "PC"),
        };
        let mut info = json!({
            "model": if pc { "PC" } else { device.name.as_str() },
            "brand": brand, "platform": platform,
            "system": device.system, "version": LARK_UA_VERSION,
            "pixelRatio": device.dpr, "screenWidth": device.width, "screenHeight": device.height,
            "windowWidth": width, "windowHeight": height
        });
        // H5 excludes gadget orientation and desktop safe area. deviceType needs
        // a newer client than the simulator's LARK_UA_VERSION (3.44).
        if !pc {
            let top = device.height - height - SIM_NAV_BAR_HEIGHT;
            let bottom = device.height
                - if device.home_indicator {
                    SIM_HOME_INDICATOR_HEIGHT
                } else {
                    0
                };
            info["statusBarHeight"] = json!(top);
            info["safeArea"] = json!({
                "left":0,"right":device.width,"top":top,"bottom":bottom,
                "width":device.width,"height":bottom-top
            });
        }
        table.insert(device.id, info);
    }
    table.into()
}

/// Map linear brightness stops to CSS sRGB channel gains in thousandths.
/// Reserve 2% of white luminance so even a zero setting stays identifiable.
/// Only the preview uses these stops. JSAPI reads retain the exact input.
pub fn backlight() -> serde_json::Value {
    let gains: Vec<u16> = (0..=100)
        .map(|percent| {
            let linear = 0.02 + 0.98 * f64::from(percent) / 100.0;
            ((1.055 * linear.powf(1.0 / 2.4) - 0.055) * 1000.0).round() as u16
        })
        .collect();
    serde_json::json!({"gains": gains, "retainOnNavigation": ["ios"]})
}

/// Larto motion presets. Values are in thousandths of g. Roll a gravity
/// vector about Y through +/-60 degrees, then back, over four seconds.
/// A shake is a separate finite X offset with three diminishing cycles.
pub fn accelerometer() -> serde_json::Value {
    let tilt: Vec<_> = (0..40)
        .map(|i| {
            let roll =
                std::f64::consts::FRAC_PI_3 * (std::f64::consts::TAU * i as f64 / 40.0).sin();
            [
                (roll.sin() * 1000.0).round() as i32,
                (-roll.cos() * 1000.0).round() as i32,
            ]
        })
        .collect();
    let shake: Vec<_> = [1800, 1250, 600]
        .into_iter()
        .flat_map(|peak| [peak, 0, -peak, 0])
        .collect();
    serde_json::json!({"intervalMs":100, "tilt":tilt, "shake":shake})
}

/// The H5 compass samples at 5 Hz. One turn takes 12 seconds, a sweep
/// travels 45 degrees either side of the chosen heading over eight seconds.
/// Offsets are tenths of a degree to avoid drift after repeated turns.
pub fn compass() -> serde_json::Value {
    let turn: Vec<_> = (0..60).map(|i| i * 60).collect();
    let sweep: Vec<_> = (0..40)
        .map(|i| (450.0 * (std::f64::consts::TAU * i as f64 / 40.0).sin()).round() as i32)
        .collect();
    serde_json::json!({"intervalMs":200, "turn":turn, "sweep":sweep})
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tilt_keeps_gravity_and_shake_returns_to_rest() {
        let profile = accelerometer();
        assert_eq!(profile["intervalMs"], 100);
        let tilt = profile["tilt"].as_array().unwrap();
        assert_eq!(tilt.len(), 40);
        assert_eq!(tilt[0], serde_json::json!([0, -1000]));
        assert_eq!(tilt[10], serde_json::json!([866, -500]));
        assert_eq!(tilt[30], serde_json::json!([-866, -500]));
        for pair in tilt {
            let x = pair[0].as_f64().unwrap();
            let z = pair[1].as_f64().unwrap();
            assert!((x.hypot(z) - 1000.).abs() < 1.);
        }
        let shake = profile["shake"].as_array().unwrap();
        assert_eq!(shake.len(), 12);
        assert_eq!(shake.last().unwrap(), 0);
        assert_eq!(shake.iter().map(|v| v.as_i64().unwrap()).sum::<i64>(), 0);
    }

    #[test]
    fn landscape_profiles_distinguish_phones_tablets_and_desktop() {
        let rows = orientations();
        assert_eq!(rows.as_object().unwrap().len(), 26);
        assert_eq!(rows["iphone-17-pro"]["sideInset"], 59);
        assert_eq!(rows["iphone-17-pro"]["viewport"]["height"], 358);
        assert_eq!(rows["iphone-13"]["locks"]["default"], false);
        assert_eq!(rows["iphone-13"]["sdk"]["clockwise"], 90);
        assert_eq!(rows["iphone-13"]["sdk"]["counterclockwise"], 270);
        assert_eq!(rows["nexus-5x"]["sdk"]["portrait"], 0);
        assert!(rows["ipad-pro"]["sdk"].is_null());
        assert_eq!(rows["nexus-5x"]["viewport"]["height"], 347);
        assert!(rows["nexus-5x"]["locks"]["default"].is_null());
        assert_eq!(rows["ipad-pro"]["viewport"]["height"], 960);
        assert!(rows["ipad-pro"]["locks"]["landscape"].is_null());
        assert!(rows.get("pc-mac").is_none());
    }

    #[test]
    fn system_info_uses_screen_coordinates_and_css_viewports() {
        let table = system_info();
        assert_eq!(table.as_object().unwrap().len(), devices().len());
        for device in devices() {
            let row = &table[&device.id];
            let (w, h) = guest_viewport(&device);
            assert_eq!(row["windowWidth"], w);
            assert_eq!(row["windowHeight"], h);
            assert_eq!(row["pixelRatio"], device.dpr);
            if device.platform == DevicePlatform::Pc {
                assert!(row.get("safeArea").is_none());
            } else {
                assert_eq!(row["safeArea"]["width"], device.width);
                assert_eq!(
                    row["safeArea"]["bottom"],
                    device.height - if device.home_indicator { 20 } else { 0 }
                );
            }
            assert!(row.get("pageOrientation").is_none());
            assert!(row.get("deviceType").is_none());
            assert!(row.get("deviceId").is_none());
        }
        assert_eq!(table["iphone-17-pro"]["safeArea"]["height"], 795);
        assert_eq!(table["nexus-5x"]["statusBarHeight"], 20);
        assert_eq!(table["ipad-pro"]["safeArea"]["bottom"], 1346);
        assert_eq!(table["pc-windows"]["platform"], "windows_nt");
        assert_eq!(table["pc-mac"]["platform"], "darwin");
        assert!(table["pc-mac"].get("statusBarHeight").is_none());
    }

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
        assert_eq!(css_viewport_from_visual_box(576.0, 360.0, 90), (640, 400));
        assert_eq!(zoom_scale(0), 1.0);
        assert_eq!(zoom_scale(999), 1.0);
    }

    #[test]
    fn fit_uses_both_axes_and_never_enlarges() {
        let fit = |width, height| {
            fit_zoom(FitCanvas {
                device_id: "ipad-pro".into(),
                width,
                height,
            })
        };
        assert_eq!(fit(410, 530), Some(38));
        assert_eq!(fit(410, 800), Some(40));
        assert_eq!(fit(512, 683), Some(50));
        assert_eq!(fit(511, 683), Some(49));
        assert_eq!(fit(512, 682), Some(49));
        assert_eq!(fit(1000, 1100), Some(75));
        assert_eq!(fit(1024, 1365), Some(85));
        assert_eq!(fit(u32::MAX, u32::MAX), Some(100));
        assert_eq!(fit(0, 1000), None);
        assert_eq!(fit(1, 1), None);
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
