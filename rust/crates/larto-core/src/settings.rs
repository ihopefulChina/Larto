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
    pub zoom: u32,
    #[serde(rename = "showDevTools")]
    pub show_dev_tools: bool,
    #[serde(rename = "urlHistory")]
    pub url_history: Vec<String>,
    #[serde(rename = "lastUrl")]
    pub last_url: String,
    pub proxy: ProxySettings,
    pub mcp: McpSettings,
    #[serde(rename = "autoCheckUpdates")]
    pub auto_check_updates: bool,
    #[serde(rename = "skippedUpdateVersion")]
    pub skipped_update_version: Option<String>,
    #[serde(rename = "mockLocation")]
    pub mock_location: Option<MockLocation>,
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
            zoom: DEFAULT_ZOOM,
            show_dev_tools: true,
            url_history: vec![],
            last_url: String::new(),
            proxy: ProxySettings::default(),
            mcp: McpSettings::default(),
            auto_check_updates: true,
            skipped_update_version: None,
            mock_location: None,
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
        if !matches!(self.proxy.mode.as_str(), "system" | "none" | "manual") {
            return Err("invalid proxy mode".into());
        }
        if self.proxy.mode == "manual" && self.proxy.url.trim().is_empty() {
            return Err("manual proxy address is required".into());
        }
        if !(1024..=65535).contains(&self.mcp.port) {
            return Err("MCP port must be between 1024 and 65535".into());
        }
        if self.url_history.len() > MAX_URL_HISTORY {
            self.url_history.truncate(MAX_URL_HISTORY);
        }
        self.url_history
            .retain(|item| item.encode_utf16().count() <= MAX_URL_LENGTH);
        if let Some(location) = &self.mock_location {
            if !(-90.0..=90.0).contains(&location.latitude)
                || !(-180.0..=180.0).contains(&location.longitude)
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

    pub fn from_json(value: &str) -> Result<Self, String> {
        let mut raw: Value = serde_json::from_str(value).map_err(|error| error.to_string())?;
        if !raw.is_object() {
            raw = Value::Object(serde_json::Map::new());
        }
        let rules = raw
            .as_object_mut()
            .and_then(|object| object.remove("mockRules"))
            .map(|value| parse_mock_rules(&value))
            .unwrap_or_default();
        let mut settings =
            serde_json::from_value::<Self>(raw).map_err(|error| error.to_string())?;
        settings.mock_rules = rules;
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
        });
        assert!(invalid.validate().is_err());
    }
}
