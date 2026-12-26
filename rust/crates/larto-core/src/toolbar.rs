//! The address field stays between debugger and page actions. Precompute
//! all five widths so resizing and toggling offline never waits on IPC.
use serde::Serialize;
use serde_json::Value;

const LEFT: [&str; 4] = ["debugger", "network", "jsapi", "console"];
const RIGHT: [&str; 4] = ["preview", "cache", "capture", "mocks"];

pub fn defaults() -> Vec<String> {
    ["debugger", "network", "preview", "cache"]
        .map(String::from)
        .to_vec()
}

pub fn normalize(input: &Value) -> Vec<String> {
    let Some(names) = input.as_array() else {
        return defaults();
    };
    let mut result = Vec::new();
    for group in [LEFT, RIGHT] {
        for name in names.iter().filter_map(Value::as_str) {
            if group.contains(&name) && !result.iter().any(|n| n == name) {
                result.push(name.to_owned());
            }
        }
    }
    if result.is_empty() && !names.is_empty() {
        defaults()
    } else {
        result
    }
}

#[derive(Debug, Serialize)]
pub struct Plan {
    normal: Vec<Vec<String>>,
    limited: Vec<Vec<String>>,
}

pub fn plan(actions: &[String]) -> Plan {
    let (left, right) = actions.split_at(
        actions
            .iter()
            .take_while(|a| LEFT.contains(&a.as_str()))
            .count(),
    );
    let rows = |limited: bool| {
        let mut start = left.to_vec();
        if limited && !start.iter().any(|s| s == "network") {
            start.push("network".into());
        }
        (4usize..=8)
            .map(|capacity| {
                let count = start.len().min(
                    capacity
                        .div_ceil(2)
                        .max(capacity.saturating_sub(right.len())),
                );
                let mut visible = start[..count].to_vec();
                // Never lose the route back to normal connectivity.
                if limited && !visible.iter().any(|s| s == "network") {
                    visible[count - 1] = "network".into();
                }
                visible.extend(right.iter().take(capacity - count).cloned());
                visible
            })
            .collect()
    };
    Plan {
        normal: rows(false),
        limited: rows(true),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn toolbar_retains_pin_order_and_allows_a_deliberately_empty_bar() {
        assert_eq!(
            normalize(&json!([
                "cache", "unknown", "jsapi", "network", "jsapi", 5, "preview"
            ])),
            ["jsapi", "network", "cache", "preview"]
        );
        assert_eq!(normalize(&json!(["obsolete"])), defaults());
        let empty = plan(&normalize(&json!([])));
        assert!(empty.normal[0].is_empty());
        assert_eq!(empty.limited[0], ["network"]);
    }

    #[test]
    fn toolbar_splits_free_space_and_keeps_active_network_visible() {
        let layout = plan(&normalize(&json!([
            "jsapi", "console", "debugger", "network", "capture", "preview", "cache", "mocks"
        ])));
        assert_eq!(layout.normal[0], ["jsapi", "console", "capture", "preview"]);
        assert_eq!(
            layout.limited[0],
            ["jsapi", "network", "capture", "preview"]
        );
        assert_eq!(layout.limited[4], layout.normal[4]);
        assert_eq!(
            plan(&normalize(&json!(["console", "preview", "cache", "mocks"]))).normal[0].len(),
            4
        );
    }
}
