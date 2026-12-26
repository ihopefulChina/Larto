use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::num::NonZeroU32;

mod batch;
pub use batch::MockBatch;
mod catalog;
pub use catalog::catalog;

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

/// Precompute the SDK's display order for each client. Indices always
/// refer to the caller's original array, including when iOS reverses it.
fn navigation(platform: &str) -> serde_json::Value {
    let ios = platform == "ios";
    let pair = |flipped: bool| if ios && !flipped { [1, 0] } else { [0, 1] };
    serde_json::json!({
        "right": pair(false),
        "flipped": pair(true),
        "emptyLeftBack": ios,
        "imageText": platform != "pc"
    })
}

/// Durations here control the desktop indicator, never hardware or the SDK
/// response. In particular, untrusted legacy duration values are not timers.
fn vibration() -> serde_json::Value {
    let methods = [
        ("vibrateShort", "short", 1),
        ("vibrateLong", "long", 3),
        ("device.notification.vibrate", "legacy", 2),
    ];
    let patterns: serde_json::Map<_, _> = methods
        .into_iter()
        .map(|(name, kind, pulses)| {
            (
                name.to_owned(),
                serde_json::json!({"kind":kind,"pulses":pulses}),
            )
        })
        .collect();
    serde_json::json!({
        "patterns": patterns,
        "platforms": ["ios", "android"],
        "holdMs": 1_600
    })
}

/// Startup-only H5 presentation rules. Never pass page text, button labels,
/// input values or callbacks through the sidecar.
pub fn feedback() -> serde_json::Value {
    serde_json::json!({
        "vibration": vibration(),
        "toastMs": 1_500,
        "loadingMs": 24 * 60 * 60 * 1_000,
        "mobileIcons": ["success", "loading", "none"],
        "pcIcons": ["success", "loading", "info", "warning", "error"],
        "maskPlatforms": ["ios", "android"],
        "sheetItems": 6,
        "promptTitleUnits": 30,
        "promptButtonUnits": 8,
        "promptLength": 140,
        "navigation": {
            "maxItems": 2,
            "imageUnits": 10240,
            "imagePrefixes": ["data:image/png;base64,", "data:image/jpg;base64,", "data:image/x-icon;base64,"],
            "ios": navigation("ios"),
            "android": navigation("android"),
            "pc": navigation("pc")
        }
    })
}

/// previewImage accepts different raster formats on each simulated client.
/// Return a startup table so no URL, header or private image data crosses RPC.
#[derive(Serialize)]
pub struct ImageFormat {
    mime: &'static str,
    extension: &'static str,
    signatures: &'static [&'static str],
    platforms: &'static [&'static str],
}

const ALL: &[&str] = &["ios", "android", "pc"];
pub const IMAGE_FORMATS: &[ImageFormat] = &[
    ImageFormat {
        mime: "image/png",
        extension: "png",
        signatures: &["89504e470d0a1a0a"],
        platforms: ALL,
    },
    ImageFormat {
        mime: "image/jpeg",
        extension: "jpg",
        signatures: &["ffd8ff"],
        platforms: ALL,
    },
    ImageFormat {
        mime: "image/gif",
        extension: "gif",
        signatures: &["474946383761", "474946383961"],
        platforms: ALL,
    },
    // RIFF length varies with the file. Match both the RIFF and WEBP identifiers.
    ImageFormat {
        mime: "image/webp",
        extension: "webp",
        signatures: &["52494646........57454250"],
        platforms: &["android", "pc"],
    },
    ImageFormat {
        mime: "image/bmp",
        extension: "bmp",
        signatures: &["424d"],
        platforms: &["pc"],
    },
];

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
    "getSystemInfo",
    "device.base.getSystemInfo",
    "filePicker",
    "chooseImage",
    "chooseVideo",
    "chooseMedia",
    "saveVideoToPhotosAlbum",
    "getVideoInfo",
    "getFileInfo",
    "readFile",
    "stat",
    "access",
    "saveFile",
    "getSavedFileInfo",
    "getSavedFileList",
    "removeSavedFile",
    "unlink",
    "compressImage",
    "getImageInfo",
    "saveImageToPhotosAlbum",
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
    "onNetworkStatusChange",
    "offNetworkStatusChange",
    "enableAccelerometer",
    "showLoading",
    "hideLoading",
    "showActionSheet",
    "showPrompt",
    "biz.navigation.setTitle",
    "biz.navigation.setLeft",
    "biz.navigation.setRight",
    "biz.navigation.setMenu",
    "biz.navigation.close",
    "biz.navigation.goBack",
    "updateMeta",
    "pageshow",
    "visibilitychange",
    "enableLeaveConfirm",
    "disableLeaveConfirm",
    "setNavigationBar",
    "setNavigationInfo",
    "navigateBack",
    "navigateClose",
    "closeWindow",
    "biz.util.openLink",
    "previewImage",
];

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Routes {
    main: &'static [&'static str],
    shell: &'static [&'static str],
    real_auth: &'static [&'static str],
    // Conditional routes. Only the simulator knows which controls
    // are active at invocation time. No page state crosses the RPC boundary.
    network: &'static [&'static str],
    scan: &'static [&'static str],
    web_preview: &'static [&'static str],
    location_updates: &'static [&'static str],
    compass: &'static [&'static str],
    accelerometer: &'static [&'static str],
    backlight: &'static [&'static str],
    orientation: &'static [&'static str],
}

/// Subsets of the shell routes. The host resolves actions synchronously
/// against its live document, without sending any page URL or bridge ID.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NavigationRoutes {
    #[serde(flatten)]
    routes: Routes,
    page_back: &'static [&'static str],
    page_close: &'static [&'static str],
    page_open: &'static [&'static str],
}

pub const NAVIGATION_ROUTES: NavigationRoutes = NavigationRoutes {
    routes: ROUTES,
    page_back: &["navigateBack", "biz.navigation.goBack"],
    page_close: &["closeWindow", "navigateClose", "biz.navigation.close"],
    page_open: &["biz.util.openLink"],
};

pub const ROUTES: Routes = Routes {
    main: MAIN_METHODS,
    shell: SHELL_METHODS,
    real_auth: &["config", "requestAuthCode", "requestAccess"],
    network: &[
        "getNetworkType",
        "device.connection.getNetworkType",
        "getConnectedWifi",
        "device.connection.getConnectedWifi",
        "getWifiStatus",
    ],
    scan: &["scanCode", "biz.util.scan"],
    web_preview: &["openSchema"],
    location_updates: &["startLocationUpdate", "stopLocationUpdate"],
    compass: &["startCompass", "stopCompass"],
    accelerometer: &["startAccelerometer", "stopAccelerometer"],
    orientation: &[
        "device.screen.lockViewOrientation",
        "device.screen.unlockViewOrientation",
    ],
    backlight: &[
        "getScreenBrightness",
        "setScreenBrightness",
        "setKeepScreenOn",
    ],
};

pub fn requires_real_auth(method: &str) -> bool {
    ROUTES.real_auth.contains(&method)
}

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Trigger {
    Back,
    Close,
    Swipe,
}

// Only dimensions cross the RPC boundary. URL validation and user consent
// belong to the Electron host. Feishu openSchema options only apply on PC.
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct PreviewSize {
    width: NonZeroU32,
    height: NonZeroU32,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PreviewRequest {
    platform: crate::devices::DevicePlatform,
    default_size: PreviewSize,
    work_area: PreviewSize,
    width: Option<NonZeroU32>,
    height: Option<NonZeroU32>,
}

impl PreviewRequest {
    pub fn size(self) -> PreviewSize {
        let mut size = self.default_size;
        if self.platform == crate::devices::DevicePlatform::Pc {
            size.width = self
                .width
                .unwrap_or(size.width)
                .max(NonZeroU32::new(640).unwrap());
            size.height = self
                .height
                .unwrap_or(size.height)
                .max(NonZeroU32::new(480).unwrap());
        }
        size.width = size.width.min(self.work_area.width);
        size.height = size.height.min(self.work_area.height);
        size
    }
}

/// Resolve a user action in the simulated container. No URL, DOM metadata,
/// confirmation text or identifiers are needed to compute the decision.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExitRequest {
    platform: crate::devices::DevicePlatform,
    trigger: Trigger,
    can_go_back: bool,
    tag: Option<bool>,
    page: Option<bool>,
    view: Option<bool>,
    confirm_back: bool,
    confirm_close: bool,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct ExitPlan {
    action: &'static str,
    confirm: bool,
}

impl ExitRequest {
    pub fn plan(self) -> ExitPlan {
        use crate::devices::DevicePlatform::*;
        if self.trigger == Trigger::Swipe && self.platform == Pc {
            return ExitPlan {
                action: "ignore",
                confirm: false,
            };
        }
        let explicit_close = self.trigger == Trigger::Close;
        let slide = self.platform != Pc && self.tag.or(self.page).or(self.view).unwrap_or(false);
        let close = explicit_close || slide || !self.can_go_back;
        // The effect refers to the button pressed. iOS edge swipes do not
        // trigger the SDK's back confirmation.
        ExitPlan {
            action: if close { "close" } else { "back" },
            confirm: match self.trigger {
                Trigger::Close => self.confirm_close,
                Trigger::Swipe if self.platform == Ios => false,
                _ => self.confirm_back,
            },
        }
    }
}

/// Rules cannot replace authentication or the commands that install the rules themselves.
pub(crate) fn is_reserved_mock_method(method: &str) -> bool {
    requires_real_auth(method) || matches!(method, "$syncMockList" | "$mockListUpdated")
}

/// Compile only the static part of guest routing. Parameter values, JS regexes
/// and response bodies never need to enter this request.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MockPlanRequest {
    rules: Vec<RuleHeader>,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RuleHeader {
    // Per-request identifiers only. The RPC never receives a website address.
    scope: Option<std::num::NonZeroUsize>,
    // Same non-empty AND clauses within this snapshot, without JS regexes.
    condition: Option<std::num::NonZeroUsize>,
    api_name: String,
    enable: bool,
    filtered: bool,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum MockRoute {
    Reserved,
    Disabled,
    Candidate,
    Shadowed { by: usize },
}

impl MockPlanRequest {
    pub fn plan(&self) -> Vec<MockRoute> {
        plan_headers(&self.rules)
    }
}

fn plan_headers(rules: &[RuleHeader]) -> Vec<MockRoute> {
    let mut first = HashMap::new();
    rules
        .iter()
        .enumerate()
        .map(|(i, rule)| {
            let name = rule.api_name.as_str();
            if is_reserved_mock_method(name) {
                return MockRoute::Reserved;
            }
            if !rule.enable {
                return MockRoute::Disabled;
            }
            let group = if rule.filtered { rule.condition } else { None };
            let first_for = |scope| {
                let default = first.get(&(name, scope, None));
                let same = group.and_then(|id| first.get(&(name, scope, Some(id))));
                default.into_iter().chain(same).min().copied()
            };
            if let Some(by) = first_for(rule.scope)
                .into_iter()
                .chain(first_for(None))
                .min()
            {
                return MockRoute::Shadowed { by };
            }
            // Older hosts only sent filtered=true. These rules may all differ.
            if !rule.filtered || group.is_some() {
                first.insert((name, rule.scope, group), i);
            }
            MockRoute::Candidate
        })
        .collect()
}

/// Preview a single editor change. Indices in the warnings always refer to
/// existing rows, even if inserting a new rule shifts them down by one.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MockEditRequest {
    rules: Vec<RuleHeader>,
    index: Option<usize>,
    draft: RuleHeader,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MockEditPlan {
    index: usize,
    blocked_by: Option<usize>,
    hides: Vec<usize>,
}

impl MockEditRequest {
    pub fn plan(self) -> Option<MockEditPlan> {
        let Self {
            mut rules,
            index,
            draft,
        } = self;
        let name = draft.api_name.as_str();
        if name.trim().is_empty() || is_reserved_mock_method(name.trim()) {
            return None;
        }
        // Keep edited rows in place. Insert a new response before the first
        // default or identical active predicate that would shadow it.
        let at = match index {
            Some(i) if i >= rules.len() => return None,
            Some(i) => i,
            None => rules
                .iter()
                .position(|r| {
                    r.enable
                        && (!r.filtered
                            || (draft.filtered
                                && draft.condition.is_some()
                                && r.condition == draft.condition))
                        && r.api_name == name
                        && (r.scope.is_none() || r.scope == draft.scope)
                })
                .unwrap_or(rules.len()),
        };
        let previous = plan_headers(&rules);
        if index.is_some() {
            rules[at] = draft;
        } else {
            rules.insert(at, draft);
        }
        let next = plan_headers(&rules);
        let blocked_by = match next[at] {
            MockRoute::Shadowed { by } => Some(by),
            _ => None,
        };
        let mut hides = Vec::new();
        for (i, route) in previous.iter().enumerate() {
            if Some(i) == index || *route != MockRoute::Candidate {
                continue;
            }
            let current = i + usize::from(index.is_none() && i >= at);
            if next[current] == (MockRoute::Shadowed { by: at }) {
                hides.push(i);
            }
        }
        Some(MockEditPlan {
            index: at,
            blocked_by,
            hides,
        })
    }
}

pub fn classify(method: &str) -> HandlerKind {
    if ROUTES.main.contains(&method) {
        HandlerKind::Main
    } else if ROUTES.shell.contains(&method) {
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
    fn same_condition_respects_method_site_order_and_older_hosts() {
        use MockRoute::*;
        let header = |method: &str, scope, condition| RuleHeader {
            api_name: method.into(),
            scope: std::num::NonZeroUsize::new(scope),
            condition: std::num::NonZeroUsize::new(condition),
            enable: true,
            filtered: true,
        };
        let rules = vec![
            header("a", 1, 1),
            header("a", 2, 1),
            header("b", 1, 1),
            header("a", 0, 1),
            header("a", 1, 1),
            header("a", 3, 1),
            header("a", 1, 2),
            header("a", 0, 0),
            header("a", 0, 0),
            RuleHeader {
                filtered: false,
                ..header("a", 0, 0)
            },
            header("a", 2, 1),
        ];
        assert_eq!(
            plan_headers(&rules),
            vec![
                Candidate,
                Candidate,
                Candidate,
                Candidate,
                Shadowed { by: 0 },
                Shadowed { by: 3 },
                Candidate,
                Candidate,
                Candidate,
                Candidate,
                Shadowed { by: 1 }
            ]
        );
        let edit = |index| {
            MockEditRequest {
                rules: rules.clone(),
                index,
                draft: header("a", 1, 1),
            }
            .plan()
            .unwrap()
        };
        assert_eq!(
            edit(None),
            MockEditPlan {
                index: 0,
                blocked_by: None,
                hides: vec![0]
            }
        );
        assert_eq!(edit(Some(4)).blocked_by, Some(0));
    }

    #[test]
    fn site_defaults_shadow_only_their_own_site() {
        use MockRoute::*;
        let header = |scope| RuleHeader {
            api_name: "getNetworkType".into(),
            scope: std::num::NonZeroUsize::new(scope),
            condition: None,
            enable: true,
            filtered: false,
        };
        let rules = vec![
            header(1),
            header(2),
            header(1),
            header(0),
            header(3),
            header(2),
        ];
        assert_eq!(
            plan_headers(&rules),
            vec![
                Candidate,
                Candidate,
                Shadowed { by: 0 },
                Candidate,
                Shadowed { by: 3 },
                Shadowed { by: 1 }
            ]
        );
        let edit = |index, scope| {
            MockEditRequest {
                rules: rules.clone(),
                index,
                draft: header(scope),
            }
            .plan()
            .unwrap()
        };
        assert_eq!(
            edit(None, 2),
            MockEditPlan {
                index: 1,
                blocked_by: None,
                hides: vec![1]
            }
        );
        assert_eq!(
            edit(None, 3),
            MockEditPlan {
                index: 3,
                blocked_by: None,
                hides: vec![]
            }
        );
        assert_eq!(edit(Some(0), 0).hides, vec![1, 3]);
        assert_eq!(edit(Some(2), 1).blocked_by, Some(0));
    }

    #[test]
    fn edited_priorities_reference_only_previously_reachable_rows() {
        let plan = |index: Option<usize>, name: &str, enable: bool, filtered: bool| {
            let header = |n: &str, e, f| RuleHeader {
                scope: None,
                condition: None,
                api_name: n.into(),
                enable: e,
                filtered: f,
            };
            MockEditRequest {
                rules: vec![
                    header("a", false, false),
                    header("a", true, true),
                    header("b", true, false),
                    header("a", true, true),
                    header("a", true, false),
                    header("a", true, true),
                ],
                index,
                draft: header(name, enable, filtered),
            }
            .plan()
        };
        assert_eq!(plan(None, "a", true, true).unwrap().index, 4);
        assert_eq!(plan(None, "a", true, false).unwrap().hides, vec![4]);
        assert_eq!(plan(Some(1), "a", true, false).unwrap().hides, vec![3, 4]);
        assert!(plan(Some(4), "a", true, false).unwrap().hides.is_empty());
        assert_eq!(plan(Some(5), "b", true, false).unwrap().blocked_by, Some(2));
        assert_eq!(plan(Some(5), "a", false, false).unwrap().blocked_by, None);
        assert_eq!(plan(None, "c", true, false).unwrap().index, 6);
        assert!(plan(Some(6), "a", true, false).is_none());
        for reserved in [
            "config",
            "requestAuthCode",
            "requestAccess",
            "$syncMockList",
            "$mockListUpdated",
            " ",
        ] {
            assert!(plan(None, reserved, true, false).is_none());
        }
    }

    #[test]
    fn jsapi_mock_routes_keep_conditional_order_and_first_catch_all() {
        use MockRoute::*;
        let make = |name: &str, enable, filtered| RuleHeader {
            scope: None,
            condition: None,
            api_name: name.into(),
            enable,
            filtered,
        };
        let mut rules = vec![
            make("a", false, false),
            make("a", true, true),
            make("b", true, false),
            make("a", true, false),
            make("a", true, true),
            make("b", true, false),
            make("a", true, false),
            make("A", true, true),
        ];
        for method in ROUTES
            .real_auth
            .iter()
            .copied()
            .chain(["$syncMockList", "$mockListUpdated"])
        {
            rules.push(make(method, true, false));
        }
        let plan = MockPlanRequest { rules }.plan();
        assert_eq!(
            &plan[..8],
            &[
                Disabled,
                Candidate,
                Candidate,
                Candidate,
                Shadowed { by: 3 },
                Shadowed { by: 2 },
                Shadowed { by: 3 },
                Candidate
            ]
        );
        assert!(plan[8..].iter().all(|item| *item == Reserved));
    }

    #[test]
    fn navigation_retains_sdk_indices_for_both_ios_orders() {
        let rules = &feedback()["navigation"];
        assert_eq!(rules["ios"]["right"], serde_json::json!([1, 0]));
        assert_eq!(rules["ios"]["emptyLeftBack"], true);
        for platform in ["android", "pc"] {
            assert_eq!(rules[platform]["right"], serde_json::json!([0, 1]));
            assert_eq!(rules[platform]["emptyLeftBack"], false);
        }
        for platform in ALL.iter().copied() {
            assert_eq!(rules[platform]["flipped"], serde_json::json!([0, 1]));
            assert_eq!(rules[platform]["imageText"], platform != "pc");
        }
    }

    #[test]
    fn vibration_feedback_preserves_fixed_routes_and_has_no_pc_pattern() {
        let rules = &feedback()["vibration"];
        assert_eq!(rules["platforms"], serde_json::json!(["ios", "android"]));
        assert_eq!(rules["holdMs"], 1600);
        let patterns = rules["patterns"].as_object().unwrap();
        assert_eq!(patterns.len(), 3);
        for (method, pulses) in [
            ("vibrateShort", 1),
            ("vibrateLong", 3),
            ("device.notification.vibrate", 2),
        ] {
            assert_eq!(classify(method), HandlerKind::Mock);
            assert_eq!(patterns[method]["pulses"], pulses);
        }
    }

    #[test]
    fn feedback_uses_a_shared_toast_lifetime_and_mobile_masks() {
        let policy = feedback();
        assert_eq!(policy["loadingMs"], 86_400_000);
        assert_eq!(
            policy["maskPlatforms"],
            serde_json::json!(["ios", "android"])
        );
        for method in ["showLoading", "hideLoading", "showToast", "hideToast"] {
            assert_eq!(classify(method), HandlerKind::Shell);
            assert!(!requires_real_auth(method));
        }
    }

    #[test]
    fn jsapi_routes_are_disjoint_and_reserve_auth_for_main() {
        let mut seen = std::collections::HashSet::new();
        for (methods, kind) in [
            (ROUTES.main, HandlerKind::Main),
            (ROUTES.shell, HandlerKind::Shell),
            (ROUTES.network, HandlerKind::Mock),
            (ROUTES.scan, HandlerKind::Mock),
            (ROUTES.web_preview, HandlerKind::Mock),
            (ROUTES.location_updates, HandlerKind::Mock),
            (ROUTES.compass, HandlerKind::Mock),
            (ROUTES.accelerometer, HandlerKind::Mock),
            (ROUTES.backlight, HandlerKind::Mock),
            (ROUTES.orientation, HandlerKind::Mock),
        ] {
            for method in methods {
                assert!(seen.insert(method), "duplicate route {method}");
                assert_eq!(classify(method), kind);
            }
        }
        assert_eq!(
            ROUTES.real_auth,
            ["config", "requestAuthCode", "requestAccess"]
        );
        for method in ROUTES.real_auth {
            assert_eq!(classify(method), HandlerKind::Main);
        }
    }

    #[test]
    fn routing_matches_the_existing_bridge_contract() {
        assert_eq!(classify("config"), HandlerKind::Main);
        assert_eq!(classify("showToast"), HandlerKind::Shell);
        assert_eq!(classify("device.vibrate"), HandlerKind::Mock);
        assert!(requires_real_auth("requestAccess"));
        assert!(!requires_real_auth("getLocation"));
    }
}
