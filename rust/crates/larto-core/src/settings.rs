use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::devices::{DEFAULT_DEVICE_ID, DEFAULT_ZOOM};
use crate::mock_rules::{parse_mock_rules, MockRule};

pub const MAX_URL_HISTORY: usize = 10;
pub const MAX_URL_LENGTH: usize = 2048;
pub const DEFAULT_MCP_PORT: u16 = 17331;
pub const SIMULATOR_COLUMN_MIN_W: u32 = 410;
pub const SIMULATOR_COLUMN_MAX_W: u32 = 16_000;

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ThemeMode {
    System,
    Light,
    Dark,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DebugPanel {
    DevTools,
    Jsapi,
    Network,
    Console,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Language {
    System,
    #[serde(rename = "zh-CN")]
    ZhCn,
    #[serde(rename = "en-US")]
    EnUs,
}

// Keep the wire names identical to the existing TypeScript settings contract.
impl Language {
    pub fn wire_name(self) -> &'static str {
        match self {
            Self::System => "system",
            Self::ZhCn => "zh-CN",
            Self::EnUs => "en-US",
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FeishuEnv {
    Feishu,
    Lark,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ProxySettings {
    pub mode: String,
    pub url: String,
    pub bypass: String,
}

impl Default for ProxySettings {
    fn default() -> Self {
        Self {
            mode: "system".into(),
            url: String::new(),
            bypass: "<local>".into(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct McpSettings {
    pub enabled: bool,
    pub port: u16,
}

impl Default for McpSettings {
    fn default() -> Self {
        Self {
            enabled: true,
            port: DEFAULT_MCP_PORT,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct MockLocation {
    pub latitude: f64,
    pub longitude: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub accuracy: Option<f64>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct PcViewport {
    pub width: u32,
    pub height: u32,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct WindowBounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    pub version: u8,
    pub theme: ThemeMode,
    pub language: Language,
    pub env: FeishuEnv,
    #[serde(rename = "deviceId")]
    pub device_id: String,
    #[serde(rename = "customDevices")]
    pub custom_devices: Vec<crate::devices::CustomDevice>,
    pub zoom: u32,
    #[serde(rename = "autoFit")]
    pub auto_fit: bool,
    pub toolbar: Vec<String>,
    #[serde(rename = "shortcutOverrides")]
    pub shortcut_overrides: crate::shortcuts::Overrides,
    #[serde(rename = "showDevTools")]
    pub show_dev_tools: bool,
    #[serde(rename = "startupPanel")]
    pub startup_panel: DebugPanel,
    #[serde(rename = "urlHistory")]
    pub url_history: Vec<String>,
    pub bookmarks: Vec<crate::addresses::Bookmark>,
    #[serde(rename = "lastUrl")]
    pub last_url: String,
    #[serde(rename = "reopenLastUrl")]
    pub reopen_last_url: bool,
    pub proxy: ProxySettings,
    pub mcp: McpSettings,
    #[serde(rename = "autoCheckUpdates")]
    pub auto_check_updates: bool,
    #[serde(rename = "skippedUpdateVersion")]
    pub skipped_update_version: Option<String>,
    #[serde(rename = "mockLocation")]
    pub mock_location: Option<MockLocation>,
    #[serde(rename = "syncBrowserLocation")]
    pub sync_browser_location: bool,
    #[serde(rename = "simulateLocationUpdates")]
    pub simulate_location_updates: bool,
    #[serde(rename = "mockRules")]
    pub mock_rules: Vec<MockRule>,
    #[serde(rename = "guestDebugIdentity")]
    pub guest_debug_identity: bool,
    #[serde(rename = "remoteDebugging")]
    pub remote_debugging: bool,
    #[serde(rename = "pcViewport")]
    pub pc_viewport: Option<PcViewport>,
    #[serde(rename = "simulatorColumnWidth")]
    pub simulator_column_width: Option<u32>,
    #[serde(rename = "windowBounds")]
    pub window_bounds: Option<WindowBounds>,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            version: 1,
            theme: ThemeMode::Dark,
            language: Language::System,
            env: FeishuEnv::Feishu,
            device_id: DEFAULT_DEVICE_ID.into(),
            custom_devices: Vec::new(),
            zoom: DEFAULT_ZOOM,
            auto_fit: true,
            toolbar: crate::toolbar::defaults(),
            shortcut_overrides: Default::default(),
            show_dev_tools: true,
            startup_panel: DebugPanel::DevTools,
            url_history: vec![],
            bookmarks: vec![],
            last_url: String::new(),
            reopen_last_url: true,
            proxy: ProxySettings::default(),
            mcp: McpSettings::default(),
            auto_check_updates: true,
            skipped_update_version: None,
            mock_location: None,
            sync_browser_location: false,
            simulate_location_updates: false,
            mock_rules: vec![],
            guest_debug_identity: false,
            remote_debugging: false,
            pc_viewport: None,
            simulator_column_width: None,
            window_bounds: None,
        }
    }
}

impl Settings {
    /// Applies the same safe bounds that are needed before settings reach a host process.
    /// Unknown JSON fields are ignored by serde when deserializing through `from_json`.
    pub fn validate(mut self) -> Result<Self, String> {
        if self.version != 1 {
            return Err("unsupported settings version".into());
        }
        if !(50..=150).contains(&self.zoom) {
            return Err("saved zoom must be between 50 and 150".into());
        }
        crate::proxy::normalize(&mut self.proxy)?;
        if !(1024..=65535).contains(&self.mcp.port) {
            return Err("MCP port must be between 1024 and 65535".into());
        }
        crate::addresses::normalize_history(&mut self.url_history);
        if !crate::addresses::can_restore(&self.last_url) {
            self.last_url.clear();
        }
        if let Some(location) = &self.mock_location {
            if !(-90.0..=90.0).contains(&location.latitude)
                || !(-180.0..=180.0).contains(&location.longitude)
                || location.accuracy.is_some_and(|v| !v.is_finite() || v < 0.0)
            {
                return Err("mock location is outside geographic bounds".into());
            }
        }
        if let Some(viewport) = &self.pc_viewport {
            if !(320..=2560).contains(&viewport.width) || !(320..=2560).contains(&viewport.height) {
                return Err("PC viewport is outside supported bounds".into());
            }
        }
        if let Some(width) = self.simulator_column_width {
            if !(SIMULATOR_COLUMN_MIN_W..=SIMULATOR_COLUMN_MAX_W).contains(&width) {
                return Err("simulator column width is outside supported bounds".into());
            }
        }
        Ok(self)
    }

    pub fn push_history(&mut self, input: &str) -> Result<(), &'static str> {
        if input.is_empty() || input.encode_utf16().count() > MAX_URL_LENGTH {
            return Err("invalid history URL");
        }
        if !crate::addresses::can_record_history(input) {
            return Err("address contains credentials");
        }
        self.url_history.insert(0, input.to_owned());
        crate::addresses::normalize_history(&mut self.url_history);
        self.last_url = if crate::addresses::can_restore(input) {
            input.to_owned()
        } else {
            String::new()
        };
        Ok(())
    }

    pub fn from_json(value: &str) -> Result<Self, String> {
        let mut raw: Value = serde_json::from_str(value).map_err(|error| error.to_string())?;
        if !raw.is_object() {
            raw = Value::Object(serde_json::Map::new());
        }
        // Older profiles stored a fixed zoom without an auto-fit switch.
        if raw.get("zoom").is_some() && raw.get("autoFit").is_none() {
            raw["autoFit"] = Value::Bool(false);
        }
        let custom_devices = raw
            .as_object_mut()
            .and_then(|object| object.remove("customDevices"))
            .map(|input| crate::devices::custom_devices(&input))
            .unwrap_or_default();
        let shortcut_overrides = raw
            .as_object_mut()
            .and_then(|object| object.remove("shortcutOverrides"))
            .map(|input| crate::shortcuts::normalize(&input))
            .unwrap_or_default();
        let toolbar = raw
            .as_object_mut()
            .and_then(|object| object.remove("toolbar"))
            .map(|input| crate::toolbar::normalize(&input))
            .unwrap_or_else(crate::toolbar::defaults);
        let rules = raw
            .as_object_mut()
            .and_then(|object| object.remove("mockRules"))
            .map(|mut value| {
                if let Some(rows) = value.as_array_mut() {
                    for row in rows {
                        if let Some(site_rule) = row.get_mut("siteRule") {
                            *row = if site_rule.get("origin").is_some() {
                                site_rule.take()
                            } else {
                                Value::Null
                            };
                        }
                    }
                }
                parse_mock_rules(&value)
            })
            .unwrap_or_default();
        // A malformed legacy entry must not discard its valid neighbours.
        if let Some(history) = raw.get_mut("urlHistory") {
            if let Some(entries) = history.as_array_mut() {
                entries.retain(Value::is_string);
            } else {
                *history = Value::Array(Vec::new());
            }
        }
        let bookmarks = raw
            .as_object_mut()
            .and_then(|object| object.remove("bookmarks"))
            .map(crate::addresses::normalize)
            .unwrap_or_default();
        let mut settings =
            serde_json::from_value::<Self>(raw).map_err(|error| error.to_string())?;
        settings.toolbar = toolbar;
        settings.shortcut_overrides = shortcut_overrides;
        settings.custom_devices = custom_devices;
        settings.mock_rules = rules;
        settings.bookmarks = bookmarks;
        settings.validate()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_match_the_current_application() {
        let settings = Settings::default();
        assert_eq!(settings.device_id, DEFAULT_DEVICE_ID);
        assert_eq!(settings.mcp.port, DEFAULT_MCP_PORT);
        assert!(settings.show_dev_tools);
        assert_eq!(settings.startup_panel, DebugPanel::DevTools);
    }

    #[test]
    fn fit_follows_the_canvas_unless_a_fixed_zoom_was_saved() {
        assert!(Settings::default().auto_fit);
        for (raw, zoom, automatic) in [
            (r#"{"theme":"light"}"#, 100, true),
            (r#"{"autoFit":false}"#, 100, false),
            (r#"{"zoom":100}"#, 100, false),
            (r#"{"zoom":90}"#, 90, false),
            (r#"{"autoFit":true,"zoom":75}"#, 75, true),
        ] {
            let settings = Settings::from_json(raw).unwrap();
            assert_eq!((settings.zoom, settings.auto_fit), (zoom, automatic));
            let saved = serde_json::to_string(&settings).unwrap();
            assert_eq!(Settings::from_json(&saved).unwrap(), settings);
        }
    }

    #[test]
    fn fitted_percentages_below_the_saved_range_only_live_in_the_canvas() {
        for zoom in [0, 38, 49, 50, 90, 100, 150, 151] {
            let raw = serde_json::json!({ "zoom": zoom }).to_string();
            assert_eq!(
                Settings::from_json(&raw).is_ok(),
                (50..=150).contains(&zoom)
            );
        }
    }

    #[test]
    fn validation_keeps_json_field_names_and_bounds() {
        let settings = Settings::default();
        let json = serde_json::to_string(&settings).unwrap();
        assert!(json.contains("deviceId"));
        assert!(Settings::from_json(r#"{"simulatorColumnWidth":16000}"#).is_ok());
        assert!(Settings::from_json(r#"{"simulatorColumnWidth":16001}"#).is_err());
        assert!(Settings::from_json(&json).is_ok());
        assert_eq!(Settings::from_json("{}").unwrap(), Settings::default());
        assert_eq!(Settings::from_json("[]").unwrap(), Settings::default());
        let scoped = Settings::from_json(
            r#"{"mockRules":[{"siteRule":{"apiName":"demo","origin":"https://a.example"}},{"siteRule":{"apiName":"demo"}},{"siteRule":{"apiName":"demo","origin":null}}]}"#,
        ).unwrap();
        assert_eq!(scoped.mock_rules.len(), 1);
        assert_eq!(
            scoped.mock_rules[0].origin.as_deref(),
            Some("https://a.example")
        );
        let with_malformed_rule =
            r#"{"mockRules":[null,{"apiName":"config"},{"apiName":"showToast"}]}"#;
        assert_eq!(
            Settings::from_json(with_malformed_rule)
                .unwrap()
                .mock_rules
                .len(),
            1
        );
        let mut invalid = settings;
        invalid.mock_location = Some(MockLocation {
            latitude: 91.0,
            longitude: 0.0,
            accuracy: None,
        });
        assert!(invalid.validate().is_err());
    }
}
