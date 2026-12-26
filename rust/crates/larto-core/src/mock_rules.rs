use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MockParamRule {
    pub name: String,
    pub reg_exp: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MockResponseEntry {
    #[serde(rename = "type")]
    pub response_type: String,
    pub json: Map<String, Value>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MockResponse {
    pub status: String,
    pub data: Vec<MockResponseEntry>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MockRule {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub origin: Option<String>,
    pub rule_name: String,
    pub enable: bool,
    pub api_name: String,
    pub param_rules: Vec<MockParamRule>,
    pub response: MockResponse,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct MockHit {
    pub rule: MockRule,
    pub payload: Map<String, Value>,
    pub ok: bool,
}

pub fn parse_mock_rules(value: &Value) -> Vec<MockRule> {
    let Some(items) = value.as_array() else {
        return vec![];
    };
    items
        .iter()
        .filter_map(|raw| {
            let object = raw.as_object()?;
            let origin = match object.get("origin") {
                None => None,
                Some(value) => {
                    let origin = value.as_str()?;
                    let page = url::Url::parse(origin).ok()?;
                    if !matches!(page.scheme(), "http" | "https")
                        || page.origin().ascii_serialization() != origin
                    {
                        return None;
                    }
                    Some(origin.to_owned())
                }
            };
            let api_name = object.get("apiName")?.as_str()?.trim().to_owned();
            if api_name.is_empty() || crate::jsapi::requires_real_auth(&api_name) {
                return None;
            }
            let params = object
                .get("paramRules")
                .and_then(Value::as_array)
                .map(|items| {
                    items
                        .iter()
                        .filter_map(|item| {
                            let item = item.as_object()?;
                            let name = item
                                .get("name")
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .to_owned();
                            let reg_exp = item
                                .get("regExp")
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .to_owned();
                            if name.is_empty() && reg_exp.is_empty() {
                                None
                            } else {
                                Some(MockParamRule { name, reg_exp })
                            }
                        })
                        .collect()
                })
                .unwrap_or_default();
            let response = object.get("response").and_then(Value::as_object);
            let status = response
                .and_then(|r| r.get("status"))
                .and_then(Value::as_str)
                .filter(|s| *s == "fail")
                .unwrap_or("success")
                .to_owned();
            let data = response
                .and_then(|r| r.get("data"))
                .and_then(Value::as_array)
                .and_then(|items| items.first())
                .map(|item| {
                    let item = item.as_object();
                    let response_type = item
                        .and_then(|i| i.get("type"))
                        .and_then(Value::as_str)
                        .unwrap_or("json")
                        .to_owned();
                    let json = item
                        .and_then(|i| i.get("json"))
                        .map(|json| match json {
                            Value::Object(value) => value.clone(),
                            Value::String(value) => serde_json::from_str(value).unwrap_or_default(),
                            _ => Map::new(),
                        })
                        .unwrap_or_default();
                    MockResponseEntry {
                        response_type,
                        json,
                    }
                })
                .into_iter()
                .collect::<Vec<_>>();
            Some(MockRule {
                origin,
                rule_name: object
                    .get("ruleName")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or(&api_name)
                    .to_owned(),
                enable: object
                    .get("enable")
                    .and_then(Value::as_bool)
                    .unwrap_or(true),
                api_name,
                param_rules: params,
                response: MockResponse {
                    status,
                    data: if data.is_empty() {
                        vec![MockResponseEntry {
                            response_type: "json".into(),
                            json: Map::new(),
                        }]
                    } else {
                        data
                    },
                },
            })
        })
        .collect()
}

fn param_matches(rule: &MockParamRule, params: &Map<String, Value>) -> bool {
    let value = params
        .get(&rule.name)
        .map(|value| match value {
            Value::String(s) => s.clone(),
            other => other.to_string(),
        })
        .unwrap_or_default();
    Regex::new(&rule.reg_exp)
        .map(|regex| regex.is_match(&value))
        .unwrap_or(false)
}

pub fn match_mock_rule(
    rules: &[MockRule],
    method: &str,
    params: &Map<String, Value>,
) -> Option<MockHit> {
    match_mock_rule_for_origin(rules, method, params, None)
}

pub fn match_mock_rule_for_origin(
    rules: &[MockRule],
    method: &str,
    params: &Map<String, Value>,
    origin: Option<&str>,
) -> Option<MockHit> {
    if crate::jsapi::is_reserved_mock_method(method) {
        return None;
    }
    for rule in rules {
        if !rule.enable
            || rule.api_name != method
            || (rule.origin.is_some() && rule.origin.as_deref() != origin)
            || !rule
                .param_rules
                .iter()
                .all(|item| param_matches(item, params))
        {
            continue;
        }
        let json = rule
            .response
            .data
            .first()
            .map(|entry| entry.json.clone())
            .unwrap_or_default();
        let ok = rule.response.status != "fail";
        let mut payload = json;
        payload.insert(
            "errMsg".into(),
            Value::String(if ok {
                crate::jsapi::ok_message(method)
            } else {
                crate::jsapi::fail_message(method)
            }),
        );
        return Some(MockHit {
            rule: rule.clone(),
            payload,
            ok,
        });
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn scoped_mock_requires_an_exact_origin() {
        let a = "http://localhost:3100";
        let rules = parse_mock_rules(&serde_json::json!([
            {"apiName":"demo","origin":null},
            {"apiName":"demo","origin":"http://localhost:3100/"},
            {"apiName":"demo","origin":"file://"},
            {"apiName":"demo","origin":"blob:http://localhost:3100/id"},
            {"apiName":"demo","origin":a}
        ]));
        assert_eq!(rules.len(), 1);
        assert!(match_mock_rule(&rules, "demo", &Map::new()).is_none());
        let check = |origin| {
            match_mock_rule_for_origin(&rules, "demo", &Map::new(), Some(origin)).is_some()
        };
        assert!(check(a));
        assert!(!check("http://localhost:3101"));
        assert!(!check("https://localhost:3100"));
    }

    #[test]
    fn malformed_entries_are_dropped_and_valid_rules_match() {
        let rules = parse_mock_rules(&json!([
            null,
            { "apiName": "config" },
            { "ruleName": "toast", "apiName": "showToast", "paramRules": [{ "name": "text", "regExp": "hello" }], "response": { "status": "success", "data": [{ "type": "json", "json": { "code": 7 } }] } }
        ]));
        assert_eq!(rules.len(), 1);
        let hit = match_mock_rule(
            &rules,
            "showToast",
            &serde_json::Map::from_iter([(String::from("text"), json!("hello world"))]),
        )
        .unwrap();
        assert!(hit.ok);
        assert_eq!(hit.payload.get("code"), Some(&json!(7)));
        assert!(match_mock_rule(&rules, "config", &Map::new()).is_none());
    }
}
