use regress::{Flags, Regex};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::HashMap;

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

fn trim_js(text: &str) -> &str {
    text.trim_matches(|c: char| c == '\u{feff}' || (c.is_whitespace() && c != '\u{85}'))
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
            let api_name = trim_js(object.get("apiName")?.as_str()?).to_owned();
            if api_name.is_empty() || crate::jsapi::requires_real_auth(&api_name) {
                return None;
            }
            // A broken filter must never broaden a rule to every request.
            let mut param_rules = match object.get("paramRules") {
                None => Vec::new(),
                Some(params) => params
                    .as_array()?
                    .iter()
                    .map(|p| {
                        Some(MockParamRule {
                            name: p.get("name")?.as_str()?.to_owned(),
                            reg_exp: p.get("regExp")?.as_str()?.to_owned(),
                        })
                    })
                    .collect::<Option<Vec<_>>>()?,
            };
            param_rules.retain(|p| !p.name.is_empty() || !p.reg_exp.is_empty());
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
                    .map(trim_js)
                    .filter(|s| !s.is_empty())
                    .unwrap_or(&api_name)
                    .to_owned(),
                enable: object
                    .get("enable")
                    .and_then(Value::as_bool)
                    .unwrap_or(true),
                api_name,
                param_rules,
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

// String(value) for values that can arrive over JSON. Array#join treats null
// entries as empty fields, and an own non-callable toString prevents conversion.
fn append_js(value: &Value, out: &mut String) -> Option<()> {
    match value {
        Value::Null => out.push_str("null"),
        Value::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        Value::Number(n) => out.push_str(ryu_js::Buffer::new().format_finite(n.as_f64()?)),
        Value::String(s) => out.push_str(s),
        Value::Object(o) if o.contains_key("toString") => return None,
        Value::Object(_) => out.push_str("[object Object]"),
        Value::Array(items) => {
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                if !item.is_null() {
                    append_js(item, out)?;
                }
            }
        }
    }
    Some(())
}

// new RegExp(source) has no u flag. Keep literal and escaped surrogate pairs
// as separate code units. In this mode \u{n} is 'u' repeated n times.
fn pattern_units(source: &str) -> Vec<u32> {
    let mut units = source.encode_utf16().map(u32::from).peekable();
    let mut out = Vec::new();
    while let Some(unit) = units.next() {
        if unit == u32::from(b'\\') {
            if let Some(next) = units.next() {
                if next == u32::from(b'u') {
                    if units.peek() == Some(&u32::from(b'{')) {
                        out.push(next);
                        continue;
                    }
                    let mut digits = units.clone();
                    let code = (0..4).try_fold(0, |n, _| {
                        Some(n * 16 + char::from_u32(digits.next()?)?.to_digit(16)?)
                    });
                    if let Some(surrogate @ 0xd800..=0xdfff) = code {
                        out.push(surrogate);
                        units = digits;
                        continue;
                    }
                }
                out.extend([unit, next]);
                continue;
            }
        }
        out.push(unit);
    }
    out
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct FilterLimit;

fn param_matches(rule: &MockParamRule, params: &Map<String, Value>) -> Result<bool, FilterLimit> {
    if rule.reg_exp.is_empty() {
        return Ok(true);
    }
    let mut text = String::new();
    if params
        .get(&rule.name)
        .is_some_and(|v| append_js(v, &mut text).is_none())
    {
        return Ok(false);
    }
    let regex =
        match Regex::from_unicode(pattern_units(&rule.reg_exp).into_iter(), Flags::default()) {
            Ok(regex) => regex,
            // regress 0.12 exposes only text for compilation errors. Engine limits
            // do not imply a failed predicate: a later default may be wrong.
            Err(e)
                if matches!(
                    e.text.as_str(),
                    "Regular expression is too deeply nested"
                        | "Capture group count limit exceeded"
                        | "Loop count limit exceeded"
                ) =>
            {
                return Err(FilterLimit)
            }
            Err(_) => return Ok(false),
        };
    let input = text.encode_utf16().collect::<Vec<_>>();
    Ok(regex.find_from_ucs2(&input, 0).next().is_some())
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
    let candidates = candidates(rules, method, origin);
    let index = first_match(
        candidates.iter().map(|rule| rule.param_rules.as_slice()),
        params,
    )
    .ok()??;
    Some(hit(candidates[index]))
}

pub fn candidates<'a>(
    rules: &'a [MockRule],
    method: &str,
    origin: Option<&str>,
) -> Vec<&'a MockRule> {
    let mut rows = vec![];
    if crate::jsapi::is_reserved_mock_method(method) {
        return rows;
    }
    for rule in rules {
        if rule.enable
            && rule.api_name == method
            && (rule.origin.is_none() || rule.origin.as_deref() == origin)
        {
            rows.push(rule);
            if rule.param_rules.iter().all(|item| item.reg_exp.is_empty()) {
                break;
            }
        }
    }
    rows
}

pub fn first_match<'a>(
    groups: impl Iterator<Item = &'a [MockParamRule]>,
    params: &Map<String, Value>,
) -> Result<Option<usize>, FilterLimit> {
    let mut results = HashMap::new();
    'rows: for (index, group) in groups.enumerate() {
        for item in group {
            let hit = *results
                .entry((&item.name, &item.reg_exp))
                .or_insert_with(|| param_matches(item, params));
            if !hit? {
                continue 'rows;
            }
        }
        return Ok(Some(index));
    }
    Ok(None)
}

pub fn hit(rule: &MockRule) -> MockHit {
    let mut payload = rule
        .response
        .data
        .first()
        .map(|entry| entry.json.clone())
        .unwrap_or_default();
    let ok = rule.response.status != "fail";
    payload.insert(
        "errMsg".into(),
        Value::String(if ok {
            crate::jsapi::ok_message(&rule.api_name)
        } else {
            crate::jsapi::fail_message(&rule.api_name)
        }),
    );
    MockHit {
        rule: rule.clone(),
        payload,
        ok,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn string_conversion_for_json_parameters() {
        for (value, expected) in [
            (json!(null), "null"),
            (json!(true), "true"),
            (json!(-0.0), "0"),
            (
                json!([1e-7, 1e-6, 1e20, 1e21]),
                "1e-7,0.000001,100000000000000000000,1e+21",
            ),
            (
                json!(["a", null, ["b", false], {}]),
                "a,,b,false,[object Object]",
            ),
        ] {
            let mut text = String::new();
            append_js(&value, &mut text).unwrap();
            assert_eq!(text, expected);
        }
        assert!(append_js(&json!([{"toString":null}]), &mut String::new()).is_none());
        assert_eq!(trim_js("\u{feff} api \u{85}"), "api \u{85}");
    }

    #[test]
    fn uses_non_unicode_js_expressions() {
        for (source, text, expected) in [
            (r"^a(?=b)", "ab", true),
            (r"^(a)\1$", "aa", true),
            (r"^\d+$", "１２３", false),
            (r"^\w+$", "你好", false),
            (r"^\s$", "\u{feff}", true),
            (r"^\s$", "\u{85}", false),
            ("^.$", "😀", false),
            ("^..$", "😀", true),
            ("^😀$", "😀", true),
            (r"^\uD83D\uDE00$", "😀", true),
            (r"^\u{61}$", "a", false),
            (r"^\\uD83D$", r"\uD83D", true),
            (r"^[", "x", false),
        ] {
            let p = MockParamRule {
                name: "v".into(),
                reg_exp: source.into(),
            };
            let params = json!({"v":text});
            assert_eq!(
                param_matches(&p, params.as_object().unwrap()),
                Ok(expected),
                "{source} {text:?}"
            );
        }
    }

    #[test]
    fn engine_limits_do_not_select_a_later_default() {
        let group = [MockParamRule {
            name: "v".into(),
            reg_exp: format!("{}a{}", "(?:".repeat(256), ")".repeat(256)),
        }];
        let params = json!({"v":"a"});
        assert_eq!(
            first_match(
                [group.as_slice(), &[]].into_iter(),
                params.as_object().unwrap()
            ),
            Err(FilterLimit)
        );
    }

    #[test]
    fn malformed_filters_cannot_turn_into_defaults() {
        for params in [
            json!(null),
            json!({}),
            json!([null]),
            json!([["tag", ""]]),
            json!([{"name":"tag","regex":"abc"}]),
            json!([{"name":"tag","regExp":null}]),
            json!([{"regExp":"abc"}]),
        ] {
            let list = parse_mock_rules(&json!([
              {"apiName":"scanCode","paramRules":params},
              {"apiName":"scanCode","ruleName":"next","paramRules":[{"name":"tag","regExp":""}]}
            ]));
            assert_eq!(list.len(), 1);
            assert_eq!(list[0].rule_name, "next");
        }
    }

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
