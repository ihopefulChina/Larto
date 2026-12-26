//! Transitions for the optional browser location override. The policy RPC
//! receives neither coordinates nor permission decisions.
use serde_json::{json, Map, Value};

pub fn policy() -> Value {
    let mut transitions = Map::new();
    for current in ["native", "point", "unavailable", "releasing"] {
        // Never hand a simulated watchPosition subscription over to the
        // system provider. Release only after its document has gone away.
        let disable = if current == "native" {
            "native"
        } else {
            "releasing"
        };
        let navigate = if current == "releasing" {
            "native"
        } else {
            current
        };
        transitions.insert(
            current.into(),
            json!({
                "disable": disable,
                "navigate": navigate,
                "set": "point",
                "clear": "unavailable",
            }),
        );
    }
    Value::Object(transitions)
}

/// A page owns one foreground stream. Subscribe/unsubscribe of individual
/// listeners stays in the H5 SDK. No page content enters this RPC.
pub fn updates() -> Value {
    let mut policy = json!({"intervalMs":5000});
    for state in ["idle", "active", "paused"] {
        let mut actions = Map::new();
        for event in [
            "start",
            "startHidden",
            "move",
            "tick",
            "hide",
            "show",
            "clear",
            "stop",
        ] {
            let action = match (state, event) {
                ("idle", "start") | ("active", "move" | "tick") | ("paused", "show") => "publish",
                ("idle", "startHidden") | ("active", "hide") => "pause",
                ("active", "clear") => "unavailable",
                ("active" | "paused", "stop") | ("paused", "clear") => "end",
                _ => "ignore",
            };
            actions.insert(event.into(), json!(action));
        }
        policy[state] = Value::Object(actions);
    }
    policy
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_foreground_stream_ignores_duplicates_and_never_replays_paused_fixes() {
        let plan = updates();
        assert_eq!(plan["idle"]["startHidden"], "pause");
        assert_eq!(plan["idle"]["start"], "publish");
        assert_eq!(plan["active"]["hide"], "pause");
        assert_eq!(plan["active"]["clear"], "unavailable");
        assert_eq!(plan["paused"]["clear"], "end");
        assert_eq!(plan["paused"]["show"], "publish");
        for state in ["active", "paused"] {
            assert_eq!(plan[state]["start"], "ignore");
            assert_eq!(plan[state]["stop"], "end");
        }
        for event in ["move", "tick"] {
            assert_eq!(plan["idle"][event], "ignore");
            assert_eq!(plan["paused"][event], "ignore");
            assert_eq!(plan["active"][event], "publish");
        }
    }

    #[test]
    fn clearing_disabling_and_reenabling_never_expose_native_mid_document() {
        let modes = policy();
        for mode in ["native", "point", "unavailable", "releasing"] {
            assert_eq!(modes[mode]["set"], "point");
            assert_eq!(modes[mode]["clear"], "unavailable");
            if mode != "native" {
                assert_eq!(modes[mode]["disable"], "releasing");
            }
        }
        assert_eq!(modes["native"]["disable"], "native");
        assert_eq!(modes["releasing"]["navigate"], "native");
        assert_eq!(modes["unavailable"]["navigate"], "unavailable");
        assert_eq!(modes["point"]["navigate"], "point");
    }
}
