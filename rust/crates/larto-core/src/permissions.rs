//! Startup decisions only. No page identifiers or user choices enter the sidecar.
use serde_json::{json, Map, Value};

fn plan(states: &[&str]) -> Option<Vec<usize>> {
    if states.contains(&"deny") {
        return None;
    }
    Some(
        states
            .iter()
            .enumerate()
            .filter_map(|(i, state)| (*state == "ask").then_some(i))
            .collect(),
    )
}

pub fn policy() -> Value {
    let states = ["ask", "allow", "deny"];
    let mut plans = Map::new();
    for a in states {
        plans.insert(a.into(), json!(plan(&[a])));
        for b in states {
            plans.insert(format!("{a},{b}"), json!(plan(&[a, b])));
        }
    }
    json!({
        "automatic": ["clipboard-sanitized-write"],
        "prompt": ["clipboard-read", "clipboard-write", "geolocation", "notifications", "fullscreen", "pointerLock", "media"],
        "media": ["audio", "video"],
        "plans": plans
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn permission_plans_respect_every_existing_choice() {
        let table = policy();
        let plans = &table["plans"];
        assert_eq!(plans.as_object().unwrap().len(), 12);
        for key in [
            "deny",
            "deny,ask",
            "ask,deny",
            "allow,deny",
            "deny,allow",
            "deny,deny",
        ] {
            assert_eq!(plans.get(key), Some(&Value::Null));
        }
        assert_eq!(plans["allow"], json!([]));
        assert_eq!(plans["allow,allow"], json!([]));
        assert_eq!(plans["ask"], json!([0]));
        assert_eq!(plans["ask,ask"], json!([0, 1]));
        assert_eq!(plans["ask,allow"], json!([0]));
        assert_eq!(plans["allow,ask"], json!([1]));
    }
}
