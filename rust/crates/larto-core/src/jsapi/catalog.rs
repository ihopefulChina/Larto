use super::ROUTES;
use serde::Serialize;
use std::collections::BTreeMap;

// Fixed-only bridge names. Payloads remain exclusively in jsapi-mocks.ts.
// Host verifies the full index against that table and its own routing contract.
const FIXED_ONLY: &[&str] = &[
    "authorize",
    "checkWatermark",
    "chooseChat",
    "chooseLocation",
    "closeBluetoothAdapter",
    "device.notification.vibrate",
    "docsPicker",
    "getBluetoothAdapterState",
    "getBluetoothDevices",
    "getChatInfo",
    "getDeviceID",
    "getSDKConfig",
    "getSetting",
    "getUserInfo",
    "mailto",
    "makePhoneCall",
    "monitorReport",
    "openBluetoothAdapter",
    "openDocument",
    "openLocation",
    "openSetting",
    "reverseGeocode",
    "sendMessageCard",
    "startBluetoothDevicesDiscovery",
    "startDeviceCredential",
    "startPasswordVerify",
    "stopBluetoothDevicesDiscovery",
    "vibrateLong",
    "vibrateShort",
];

#[derive(Serialize)]
pub struct Entry {
    method: &'static str,
    group: &'static str,
    sdk: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    callbacks: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    topic: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    contact: Option<Contact>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    events: Vec<Event>,
}

// H5 makePhoneCall and mailto are fixed mocks. Supply the validation rules
// once, never the arguments or the shape of an individual call.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Contact {
    mobile_since: &'static str,
    harmony_since: &'static str,
    fields: &'static [(&'static str, Field)],
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
enum Field {
    RequiredText,
    Text,
    TextList,
}

fn contact(method: &str) -> Option<Contact> {
    use Field::*;
    let fields: &'static [_] = match method {
        "makePhoneCall" => &[("phoneNumber", RequiredText)],
        "mailto" => &[
            ("to", TextList),
            ("cc", TextList),
            ("bcc", TextList),
            ("subject", Text),
            ("body", Text),
        ],
        _ => return None,
    };
    Some(Contact {
        mobile_since: "3.44",
        harmony_since: "7.35",
        fields,
    })
}

// An outbound event is associated with a bridge call, never an alias
// for that call. DOM menu clicks do not have a tt listener in the H5 SDK.
#[derive(Serialize)]
struct Event {
    name: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    listen: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    remove: Option<String>,
}

fn events(method: &str) -> Vec<Event> {
    let names: &[&'static str] = match method {
        "setNavigationBar" => &["onLeftNavigationBarClick", "onRightNavigationBarClick"],
        "biz.navigation.setMenu" => &["onMenuItemClick"],
        "enableLeaveConfirm" => &["onLeaveConfirmCancel"],
        "onNetworkStatusChange" => &["onNetworkStatusChange"],
        "startLocationUpdate" => &["onLocationChange", "onLocationChangeError"],
        "startCompass" => &["onCompassChange"],
        "enableAccelerometer" => &["onAccelerometerChange"],
        _ => &[],
    };
    names
        .iter()
        .map(|&name| {
            let sdk = name != "onMenuItemClick";
            Event {
                name,
                listen: sdk.then(|| format!("tt.{name}")),
                remove: sdk.then(|| format!("tt.off{}", &name[2..])),
            }
        })
        .collect()
}

// Observed callback options for H5 SDK 1.5.16, 1.5.23 and 1.5.48 with
// successful and failed user rules. Hints only, never used for delivery.
fn legacy_callbacks(name: &str) -> Option<&'static str> {
    Some(match name {
        "biz.navigation.setRight"
        | "biz.navigation.setTitle"
        | "biz.util.copyText"
        | "device.notification.alert"
        | "device.notification.showPreloader"
        | "device.notification.toast" => "successFail",
        "biz.util.getClipboardInfo"
        | "biz.util.openLink"
        | "device.connection.getGatewayIP"
        | "device.geolocation.get"
        | "device.geolocation.start"
        | "device.geolocation.stop"
        | "device.screen.lockViewOrientation"
        | "device.screen.unlockViewOrientation" => "onSuccessFail",
        "biz.navigation.close"
        | "biz.navigation.goBack"
        | "biz.navigation.setLeft"
        | "biz.navigation.setMenu"
        | "biz.util.getAppLanguage"
        | "biz.util.scan"
        | "device.notification.confirm"
        | "device.notification.prompt" => "onSuccessOnly",
        "device.notification.hidePreloader" => "none",
        _ => return None,
    })
}

// Supplemental search terms for methods whose routing group does not
// describe their feature. The renderer supplies translated labels.
fn topic(method: &str) -> Option<&'static str> {
    Some(match method {
        "makePhoneCall" => "phone",
        "mailto" => "mail",
        "getUserInfo" => "userInfo",
        "authorize" => "grant",
        "getSetting" => "readGrants",
        "openSetting" => "openGrants",
        "startDeviceCredential" => "unlock",
        "startPasswordVerify" => "password",
        "checkWatermark" => "watermark",
        "biz.navigation.close"
        | "biz.navigation.goBack"
        | "biz.navigation.setLeft"
        | "biz.navigation.setMenu"
        | "biz.navigation.setRight"
        | "biz.navigation.setTitle"
        | "setNavigationBar"
        | "setNavigationInfo"
        | "closeWindow" => "nav",
        "device.notification.alert"
        | "device.notification.confirm"
        | "device.notification.prompt"
        | "showModal"
        | "showPrompt" => "dialog",
        "device.notification.toast"
        | "device.notification.showPreloader"
        | "device.notification.hidePreloader"
        | "showToast"
        | "hideToast"
        | "showLoading"
        | "hideLoading" => "toast",
        "biz.util.getClipboardInfo"
        | "biz.util.copyText"
        | "getClipboardData"
        | "setClipboardData" => "clipboard",
        "biz.util.getAppLanguage" => "language",
        "device.geolocation.get"
        | "device.geolocation.start"
        | "device.geolocation.stop"
        | "getLocation"
        | "loadLocation"
        | "chooseLocation"
        | "openLocation"
        | "startLocationUpdate"
        | "stopLocationUpdate" => "location",
        "device.screen.lockViewOrientation" | "device.screen.unlockViewOrientation" => {
            "orientation"
        }
        "device.notification.vibrate" | "vibrateShort" | "vibrateLong" => "vibration",
        "device.connection.getGatewayIP" | "getIp" => "gateway",
        _ => return None,
    })
}

// Only known SDK calls. A public method isn't necessarily the name sent
// over the bridge. Event listeners are not additional invokable methods.
fn sdk_names(name: &str) -> Vec<String> {
    match name {
        "enableAccelerometer" => vec![
            "tt.startAccelerometer".into(),
            "tt.stopAccelerometer".into(),
        ],
        // H5 SDK 1.5.48 sends loading through the Toast bridge pair.
        "showToast" => vec!["tt.showToast".into(), "tt.showLoading".into()],
        "hideToast" => vec!["tt.hideToast".into(), "tt.hideLoading".into()],
        "authorize"
        | "checkWatermark"
        | "chooseChat"
        | "chooseImage"
        | "chooseLocation"
        | "chooseMedia"
        | "chooseVideo"
        | "closeBluetoothAdapter"
        | "closeWindow"
        | "compressImage"
        | "disableLeaveConfirm"
        | "docsPicker"
        | "enableLeaveConfirm"
        | "filePicker"
        | "getBluetoothAdapterState"
        | "getBluetoothDevices"
        | "getChatInfo"
        | "getClipboardData"
        | "getConnectedWifi"
        | "getDeviceID"
        | "getImageInfo"
        | "getLocation"
        | "getNetworkType"
        | "getScreenBrightness"
        | "getSetting"
        | "getSystemInfo"
        | "getUserInfo"
        | "getVideoInfo"
        | "getWifiStatus"
        | "mailto"
        | "makePhoneCall"
        | "offNetworkStatusChange"
        | "onNetworkStatusChange"
        | "openBluetoothAdapter"
        | "openDocument"
        | "openLocation"
        | "openSchema"
        | "openSetting"
        | "previewImage"
        | "requestAccess"
        | "requestAuthCode"
        | "reverseGeocode"
        | "saveImageToPhotosAlbum"
        | "saveVideoToPhotosAlbum"
        | "scanCode"
        | "sendMessageCard"
        | "setClipboardData"
        | "setKeepScreenOn"
        | "setNavigationBar"
        | "setScreenBrightness"
        | "showActionSheet"
        | "showModal"
        | "showPrompt"
        | "startBluetoothDevicesDiscovery"
        | "startCompass"
        | "startDeviceCredential"
        | "startLocationUpdate"
        | "startPasswordVerify"
        | "stopBluetoothDevicesDiscovery"
        | "stopCompass"
        | "stopLocationUpdate"
        | "updateMeta"
        | "vibrateLong"
        | "vibrateShort" => vec![format!("tt.{name}")],
        "config"
        | "device.base.getSystemInfo"
        | "device.connection.getNetworkType"
        | "device.notification.vibrate"
        | "device.connection.getConnectedWifi" => vec![format!("h5sdk.{name}")],
        "readFile" | "stat" | "access" | "unlink" | "getFileInfo" | "getSavedFileInfo"
        | "getSavedFileList" | "removeSavedFile" | "saveFile" => {
            let mut entries = vec![format!("tt.getFileSystemManager().{name}")];
            if matches!(name, "saveFile" | "getSavedFileList" | "removeSavedFile") {
                entries.push(format!("tt.{name}"));
            }
            entries
        }
        _ => vec![],
    }
}

// Keep the catalog independent of page data, installed rules and the active
// device. Conditions are evaluated in the shell with the live routing snapshot.
pub fn catalog() -> Vec<Entry> {
    let mut groups = BTreeMap::new();
    for (group, names) in [
        ("fixed", FIXED_ONLY),
        ("main", ROUTES.main),
        ("shell", ROUTES.shell),
        ("network", ROUTES.network),
        ("scan", ROUTES.scan),
        ("locationUpdates", ROUTES.location_updates),
        ("compass", ROUTES.compass),
        ("webPreview", ROUTES.web_preview),
        ("accelerometer", ROUTES.accelerometer),
        ("backlight", ROUTES.backlight),
        ("orientation", ROUTES.orientation),
        ("auth", ROUTES.real_auth),
    ] {
        for &name in names {
            groups.insert(name, group);
        }
    }
    groups
        .into_iter()
        .map(|(method, group)| {
            let callbacks = legacy_callbacks(method);
            let sdk = if callbacks.is_some() {
                vec![format!("h5sdk.{method}")]
            } else {
                sdk_names(method)
            };
            Entry {
                method,
                group,
                sdk,
                callbacks,
                topic: topic(method),
                contact: contact(method),
                events: events(method),
            }
        })
        .collect()
}

#[test]
fn contact_fields_describe_only_the_two_fixed_h5_calls() {
    use Field::*;
    let rows = catalog();
    let contacts: Vec<_> = rows.iter().filter(|e| e.contact.is_some()).collect();
    assert_eq!(contacts.len(), 2);
    for entry in contacts {
        let spec = entry.contact.as_ref().unwrap();
        assert_eq!(entry.group, "fixed");
        assert_eq!((spec.mobile_since, spec.harmony_since), ("3.44", "7.35"));
        match entry.method {
            "makePhoneCall" => {
                assert_eq!(entry.topic, Some("phone"));
                assert_eq!(spec.fields, &[("phoneNumber", RequiredText)]);
            }
            "mailto" => {
                assert_eq!(entry.topic, Some("mail"));
                assert_eq!(
                    spec.fields,
                    &[
                        ("to", TextList),
                        ("cc", TextList),
                        ("bcc", TextList),
                        ("subject", Text),
                        ("body", Text)
                    ]
                );
            }
            _ => panic!("unexpected contact method"),
        }
    }
}

#[test]
fn unique_bridge_names_and_directional_accelerometer_calls() {
    use std::collections::HashSet;
    let rows = catalog();
    assert_eq!(rows.len(), 117);
    let events: Vec<_> = rows.iter().flat_map(|e| &e.events).collect();
    assert_eq!(
        events.iter().map(|e| e.name).collect::<HashSet<_>>().len(),
        9
    );
    assert_eq!(events.len(), 9);
    for e in events {
        if e.name == "onMenuItemClick" {
            assert!(e.listen.is_none() && e.remove.is_none());
        } else {
            assert_eq!(e.listen.as_ref().unwrap(), &format!("tt.{}", e.name));
            assert!(e.remove.as_ref().unwrap().starts_with("tt.off"));
        }
    }
    assert!(rows.windows(2).all(|p| p[0].method < p[1].method));
    assert_eq!(rows.iter().filter(|e| e.group == "auth").count(), 3);
    let mut seen = HashSet::new();
    for e in &rows {
        assert!(!super::is_reserved_mock_method(e.method) || e.group == "auth");
        for name in &e.sdk {
            assert!(seen.insert(name));
        }
    }
    assert_eq!(seen.len(), 110);
    assert_eq!(rows.iter().filter(|e| e.callbacks.is_some()).count(), 23);
    for e in rows.iter().filter(|e| e.callbacks.is_some()) {
        assert_eq!(e.sdk, [format!("h5sdk.{}", e.method)]);
        assert_ne!(e.group, "auth");
    }
    let row = |m: &str| rows.iter().find(|e| e.method == m).unwrap();
    assert_eq!(
        row("device.notification.vibrate").sdk,
        ["h5sdk.device.notification.vibrate"]
    );
    assert_eq!(row("biz.util.scan").group, "scan");
    assert_eq!(row("biz.util.scan").callbacks, Some("onSuccessOnly"));
    assert_eq!(
        row("biz.navigation.setTitle").callbacks,
        Some("successFail")
    );
    assert_eq!(
        row("device.geolocation.get").callbacks,
        Some("onSuccessFail")
    );
    assert_eq!(
        row("device.notification.hidePreloader").callbacks,
        Some("none")
    );
    assert!(row("config").callbacks.is_none());
    assert_eq!(row("device.notification.toast").topic, Some("toast"));
    assert_eq!(row("biz.util.scan").topic, None);
    assert_eq!(row("biz.navigation.setTitle").topic, Some("nav"));
    assert_eq!(row("device.geolocation.start").topic, Some("location"));
    for (method, label) in [
        ("getUserInfo", "userInfo"),
        ("authorize", "grant"),
        ("getSetting", "readGrants"),
        ("openSetting", "openGrants"),
        ("startDeviceCredential", "unlock"),
        ("startPasswordVerify", "password"),
        ("checkWatermark", "watermark"),
    ] {
        assert_eq!(row(method).topic, Some(label));
        assert_eq!(row(method).group, "fixed");
        assert!(!super::is_reserved_mock_method(method));
    }
    assert_eq!(row("config").topic, None);
    assert!(legacy_callbacks("biz.util.unknown").is_none());
    assert_eq!(row("requestAuthCode").group, "auth");
    assert_eq!(
        row("enableAccelerometer").sdk,
        ["tt.startAccelerometer", "tt.stopAccelerometer"]
    );
    assert!(row("startAccelerometer").sdk.is_empty());
    assert_eq!(row("showToast").sdk, ["tt.showToast", "tt.showLoading"]);
    assert_eq!(row("hideToast").sdk, ["tt.hideToast", "tt.hideLoading"]);
    assert!(row("showLoading").sdk.is_empty());
    assert_eq!(row("config").sdk, ["h5sdk.config"]);
    assert_eq!(row("readFile").sdk, ["tt.getFileSystemManager().readFile"]);
    assert!(!rows.iter().any(|e| e.method == "readFileSync"));
}
