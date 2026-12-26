//! Only confirmed preferences reach this module. Recording and dispatch stay in Electron.
use std::collections::{BTreeMap, BTreeSet};

use serde_json::Value;

type Changes = BTreeMap<String, Option<String>>;
pub type Overrides = BTreeMap<String, Changes>;

fn allowed(key: &str, mac: bool) -> bool {
    if !mac && matches!(key, "Alt+ArrowLeft" | "Alt+ArrowRight") {
        return true;
    }
    if matches!(
        key.strip_prefix("Shift+").unwrap_or(key),
        "F1" | "F2" | "F3" | "F4" | "F5" | "F6" | "F7" | "F8" | "F9" | "F12"
    ) {
        return true;
    }
    let Some(rest) = key.strip_prefix(if mac { "Meta+" } else { "Control+" }) else {
        return false;
    };
    // Leave application accelerators, editing commands and window management to the host.
    if matches!(
        rest,
        "KeyA"
            | "KeyC"
            | "KeyD"
            | "KeyH"
            | "KeyL"
            | "KeyM"
            | "KeyQ"
            | "KeyR"
            | "KeyV"
            | "KeyW"
            | "KeyX"
            | "KeyY"
            | "KeyZ"
            | "Shift+KeyD"
            | "Shift+KeyR"
            | "Shift+KeyV"
            | "Shift+KeyW"
            | "Shift+KeyZ"
            | "Shift+KeyQ"
    ) {
        return false;
    }
    if mac
        && matches!(
            rest,
            "Shift+Digit3" | "Shift+Digit4" | "Shift+Digit5" | "Shift+Digit6"
        )
    {
        return false;
    }
    let code = rest.strip_prefix("Shift+").unwrap_or(rest);
    matches!(code, "BracketLeft" | "BracketRight")
        || matches!(
            code.as_bytes(),
            [b'K', b'e', b'y', b'A'..=b'Z'] | [b'D', b'i', b'g', b'i', b't', b'0'..=b'9']
        )
}

/// Validate the entire platform, including inherited keys and the two F3 alternatives.
/// Treat swaps atomically. Dropping only one invalid entry could steal another command.
pub fn normalize(input: &Value) -> Overrides {
    let tables = crate::window::shortcuts();
    let mut result = Overrides::new();
    for platform in ["darwin", "win32", "linux"] {
        let Some(entries) = input.get(platform).and_then(Value::as_object) else {
            continue;
        };
        let mac = platform == "darwin";
        let mut effective = BTreeMap::new();
        for (action, keys) in &tables[if mac { "mac" } else { "other" }] {
            effective.insert(action.to_string(), Some(keys[0].as_str()));
            if let Some(other) = keys.get(1) {
                effective.insert(format!("{action}Alt"), Some(other.as_str()));
            }
        }
        let mut changes = Changes::new();
        let valid = entries.iter().all(|(name, value)| {
            let Some(slot) = effective.get_mut(name) else {
                return false;
            };
            let next = match value {
                Value::Null => None,
                Value::String(s) if allowed(s, mac) => Some(s.as_str()),
                _ => return false,
            };
            if *slot != next {
                changes.insert(name.clone(), next.map(str::to_owned));
                *slot = next;
            }
            true
        });
        let mut used = BTreeSet::new();
        if valid && !changes.is_empty() && effective.values().flatten().all(|key| used.insert(*key))
        {
            result.insert(platform.to_string(), changes);
        }
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn shortcuts_preserve_swaps_unbinding_and_platform_isolation() {
        let settings = json!({
            "darwin":{"find":"Meta+KeyG","findNext":"Meta+KeyF","findNextAlt":null,"back":"Meta+BracketLeft"},
            "win32":{"find":"Control+Shift+KeyF","openPreview":null},
            "linux":{"find":"F3"},
            "android":{"find":"F1"}
        });
        let output = normalize(&settings);
        assert_eq!(
            json!(output),
            json!({
                "darwin":{"find":"Meta+KeyG","findNext":"Meta+KeyF","findNextAlt":null},
                "win32":{"find":"Control+Shift+KeyF","openPreview":null}
            })
        );
        assert_eq!(normalize(&json!(output)), output);
    }

    #[test]
    fn shortcuts_reject_invalid_unsafe_or_duplicate_keys() {
        for key in [
            "KeyF",
            "Meta+KeyR",
            "Meta+Shift+KeyD",
            "Meta+KeyC",
            "Meta+Shift+Digit4",
            "Control+KeyP",
            "F11",
            "Shift+F3",
            "Meta+KeyG",
            "Meta+KeyGG",
            "Meta+KeyG\n",
            "Meta+Shift+Shift+KeyT",
            "Meta+Digit９",
            "",
        ] {
            assert!(
                normalize(&json!({"darwin":{"find":key,"back":null}})).is_empty(),
                "{key}"
            );
        }
        for data in [
            json!(null),
            json!([]),
            json!({"find":"F2","extra":null}),
            json!({"find":42}),
            json!({"find":"F2","back":"F2"}),
        ] {
            let output = normalize(&json!({"linux":data,"win32":{"find":"Control+Digit9"}}));
            assert_eq!(json!(output), json!({"win32":{"find":"Control+Digit9"}}));
        }
    }
}
