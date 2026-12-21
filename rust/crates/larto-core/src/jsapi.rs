use serde::{Deserialize, Serialize};

pub const JSAPI_NOT_LOGGED_IN: i32 = 99991691;
pub const JSAPI_NETWORK: i32 = 1014;
pub const JSAPI_INVALID_PARAM: i32 = 104;
pub const JSAPI_NOT_SUPPORTED: i32 = 1001;
pub const JSAPI_USER_CANCEL: i32 = 1002;
pub const JSAPI_ACCESS_REFUSED: i32 = 20047;
pub const JSAPI_ACCESS_INTERNAL: i32 = 20050;

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum HandlerKind {
    Main,
    Shell,
    Mock,
}

const MAIN_METHODS: &[&str] = &[
    "config",
    "requestAuthCode",
    "requestAccess",
    "biz.util.copyText",
    "setClipboardData",
    "biz.util.getClipboardInfo",
    "getClipboardData",
    "device.connection.getGatewayIP",
    "getIp",
    "device.geolocation.get",
    "device.geolocation.start",
    "device.geolocation.stop",
    "getLocation",
    "loadLocation",
    "biz.util.getAppLanguage",
];

const SHELL_METHODS: &[&str] = &[
    "device.notification.alert",
    "device.notification.confirm",
    "device.notification.prompt",
    "device.notification.toast",
    "device.notification.showPreloader",
    "device.notification.hidePreloader",
    "showModal",
    "showToast",
    "hideToast",
    "showActionSheet",
    "showPrompt",
    "biz.navigation.setTitle",
    "biz.navigation.setLeft",
    "biz.navigation.setRight",
    "biz.navigation.setMenu",
    "biz.navigation.close",
    "biz.navigation.goBack",
    "setNavigationBar",
    "setNavigationInfo",
    "navigateBack",
    "navigateClose",
    "biz.util.openLink",
    "previewImage",
];

pub fn requires_real_auth(method: &str) -> bool {
    matches!(method, "config" | "requestAuthCode" | "requestAccess")
}

pub fn classify(method: &str) -> HandlerKind {
    if MAIN_METHODS.contains(&method) {
        HandlerKind::Main
    } else if SHELL_METHODS.contains(&method) {
        HandlerKind::Shell
    } else {
        HandlerKind::Mock
    }
}

pub fn ok_message(method: &str) -> String {
    format!("{method}:ok")
}
pub fn fail_message(method: &str) -> String {
    format!("{method}:fail")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn routing_matches_the_existing_bridge_contract() {
        assert_eq!(classify("config"), HandlerKind::Main);
        assert_eq!(classify("showToast"), HandlerKind::Shell);
        assert_eq!(classify("device.vibrate"), HandlerKind::Mock);
        assert!(requires_real_auth("requestAccess"));
        assert!(!requires_real_auth("getLocation"));
    }
}
