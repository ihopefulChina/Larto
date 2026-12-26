use crate::devices::{devices, DevicePlatform, DeviceSpec};
use serde::Serialize;

/// Build one entry per actual preset, with one key per marketed model.
/// Search text stays in the renderer. No UA, preferences or page data is needed.
#[derive(Debug, Serialize)]
pub struct Entry {
    id: String,
    models: Vec<String>,
    tags: Vec<String>,
    system: String,
}

fn entry(d: DeviceSpec) -> Entry {
    let (width, height) = (d.width, d.height);
    let mut tags = vec![
        width.to_string(),
        height.to_string(),
        format!("{width}x{height}"),
        format!("{height}x{width}"),
        format!("dpr{}", d.dpr),
    ];
    let group: &[&str] = match d.platform {
        DevicePlatform::Ios if d.id.starts_with("ipad") => &["ios", "苹果", "平板", "tablet"],
        DevicePlatform::Ios => &["ios", "苹果", "手机", "phone"],
        DevicePlatform::Android => &["android", "安卓", "手机", "phone"],
        DevicePlatform::Pc if d.id == "pc-mac" => &["pc", "电脑", "desktop", "mac", "macos"],
        DevicePlatform::Pc => &["pc", "电脑", "desktop", "win", "windows"],
    };
    tags.extend(group.iter().map(|s| s.to_string()));
    let models = if d.platform == DevicePlatform::Pc {
        vec![
            d.id.replace('-', ""),
            d.name.to_lowercase().replace(['(', ')'], ""),
        ]
    } else {
        d.name
            .split('/')
            .map(|alias| {
                let key = alias.to_lowercase().replace(' ', "").replace('+', "plus");
                if d.id.starts_with("iphone") && !key.starts_with("iphone") {
                    format!("iphone{key}")
                } else {
                    key
                }
            })
            .collect()
    };
    Entry {
        id: d.id,
        models,
        tags,
        system: d.system.to_lowercase().replace(' ', "").replace('_', "."),
    }
}

pub fn index() -> Vec<Entry> {
    devices().into_iter().map(entry).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn separates_models_sharing_a_preset_from_os_and_dimensions() {
        let entries = index();
        assert_eq!(entries.len(), 28);
        let row = |id: &str| entries.iter().find(|r| r.id == id).unwrap();
        let old = row("iphone-8-plus");
        assert_eq!(
            old.models,
            ["iphone6plus", "iphone6splus", "iphone7plus", "iphone8plus"]
        );
        assert_eq!(old.system, "ios14.2.0");
        assert_eq!(
            row("iphone-13-pro-max").models,
            ["iphone13promax", "iphone14plus"]
        );
        assert_eq!(
            row("iphone-16-pro-max").models,
            ["iphone16promax", "iphone17promax"]
        );
        assert_eq!(row("ipad").models, ["ipad", "ipadmini"]);
        for tag in ["dpr2.6", "安卓", "411x731", "731x411"] {
            assert!(row("nexus-5x").tags.iter().any(|t| t == tag));
        }
    }
}
