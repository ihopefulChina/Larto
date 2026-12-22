//! Line-delimited JSON-RPC adapter for the platform-independent Larto core.
//!
//! One JSON-RPC request is read from stdin per line and at most one response is
//! written to stdout per line. Logs must stay off stdout so an Electron host can
//! parse the stream safely.

use larto_core::{devices, http, jsapi, mock_rules, preview, settings, url, window};
use serde::Serialize;
use serde_json::{json, Map, Value};
use std::path::Path;

mod account;
mod storage;

const JSONRPC_VERSION: &str = "2.0";

#[derive(Debug, Serialize)]
struct RpcError {
    code: i32,
    message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    data: Option<Value>,
}

#[derive(Debug, Serialize)]
struct RpcResponse {
    jsonrpc: &'static str,
    id: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    result: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<RpcError>,
}

impl RpcResponse {
    fn result(id: Value, result: Value) -> Self {
        Self {
            jsonrpc: JSONRPC_VERSION,
            id,
            result: Some(result),
            error: None,
        }
    }

    fn error(id: Value, code: i32, message: impl Into<String>) -> Self {
        Self {
            jsonrpc: JSONRPC_VERSION,
            id,
            result: None,
            error: Some(RpcError {
                code,
                message: message.into(),
                data: None,
            }),
        }
    }
}

/// Handles one input line. `None` means the line was a notification and has no
/// response. Blank lines are ignored. Parse errors return a JSON-RPC error with
/// a null id so the caller can recover without restarting the process.
pub fn handle_line(line: &str) -> Result<Option<String>, String> {
    handle_line_in(line, None)
}

pub fn handle_line_in(line: &str, profile: Option<&Path>) -> Result<Option<String>, String> {
    handle_with(line, profile, dispatch_method)
}

/// Session files are accessible only in the dedicated --account process.
pub fn handle_account_line_in(
    line: &str,
    profile: Option<&Path>,
) -> Result<Option<String>, String> {
    handle_with(line, profile, account::dispatch)
}

type Handler = fn(&str, &Value, Option<&Path>) -> Result<Value, DispatchError>;

fn handle_with(
    line: &str,
    profile: Option<&Path>,
    handler: Handler,
) -> Result<Option<String>, String> {
    if line.trim().is_empty() {
        return Ok(None);
    }
    let request = match serde_json::from_str::<Value>(line) {
        Ok(request) => request,
        Err(error) => {
            return serialize_response(RpcResponse::error(
                Value::Null,
                -32700,
                format!("Parse error: {error}"),
            ))
            .map(Some);
        }
    };

    let (has_id, response) = dispatch(request, profile, handler);
    if !has_id {
        return Ok(None);
    }
    serialize_response(response).map(Some)
}

fn serialize_response(response: RpcResponse) -> Result<String, String> {
    serde_json::to_string(&response).map_err(|error| error.to_string())
}

fn dispatch(request: Value, profile: Option<&Path>, handler: Handler) -> (bool, RpcResponse) {
    let id = request.get("id").cloned().unwrap_or(Value::Null);
    let has_id = request
        .as_object()
        .is_some_and(|object| object.contains_key("id"));
    let Some(object) = request.as_object() else {
        return (has_id, RpcResponse::error(id, -32600, "Invalid Request"));
    };
    if object.get("jsonrpc").and_then(Value::as_str) != Some(JSONRPC_VERSION) {
        return (
            has_id,
            RpcResponse::error(id, -32600, "Invalid Request: jsonrpc must be \"2.0\""),
        );
    }
    let Some(method) = object.get("method").and_then(Value::as_str) else {
        return (
            has_id,
            RpcResponse::error(id, -32600, "Invalid Request: method is required"),
        );
    };
    let params = object.get("params").cloned().unwrap_or_else(|| json!({}));
    let result = match handler(method, &params, profile) {
        Ok(value) => RpcResponse::result(id, value),
        Err(error) => RpcResponse::error(id, error.code, error.message),
    };
    (has_id, result)
}

struct DispatchError {
    code: i32,
    message: String,
}

impl DispatchError {
    fn invalid_params(message: impl Into<String>) -> Self {
        Self {
            code: -32602,
            message: message.into(),
        }
    }

    fn method_not_found(method: &str) -> Self {
        Self {
            code: -32601,
            message: format!("Method not found: {method}"),
        }
    }
}

fn params_object(params: &Value) -> Result<&Map<String, Value>, DispatchError> {
    params
        .as_object()
        .ok_or_else(|| DispatchError::invalid_params("params must be an object"))
}

fn required_string<'a>(
    params: &'a Map<String, Value>,
    name: &str,
) -> Result<&'a str, DispatchError> {
    params
        .get(name)
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| {
            DispatchError::invalid_params(format!("params.{name} must be a non-empty string"))
        })
}

fn dispatch_method(
    method: &str,
    params: &Value,
    profile: Option<&Path>,
) -> Result<Value, DispatchError> {
    match method {
        "devices.profiles" | "window.sizes" => {
            if !params_object(params)?.is_empty() {
                return Err(DispatchError::invalid_params("expected empty params"));
            }
            if method == "window.sizes" {
                Ok(serde_json::to_value(window::sizes()).expect("window sizes are serializable"))
            } else {
                Ok(serde_json::to_value(devices::profiles())
                    .expect("device profiles are serializable"))
            }
        }
        "preview.mobile" => {
            params_object(params)?;
            let request = serde_json::from_value(params.clone())
                .map_err(|_| DispatchError::invalid_params("invalid mobile preview parameters"))?;
            Ok(serde_json::to_value(preview::mobile(request))
                .expect("mobile preview is serializable"))
        }
        "http.prepare" | "openapi.prepare" => {
            // Do not echo a malformed parameter (it may contain private data).
            let invalid = |_| DispatchError::invalid_params("invalid request parameters");
            let request = if method == "http.prepare" {
                http::prepare(serde_json::from_value(params.clone()).map_err(invalid)?)
            } else {
                http::prepare_openapi(serde_json::from_value(params.clone()).map_err(invalid)?)
            }
            .map_err(DispatchError::invalid_params)?;
            Ok(serde_json::to_value(request).expect("request plan is serializable"))
        }
        "settings.load" | "settings.save" | "logs.append" => {
            storage::dispatch(profile, method, params_object(params)?)
        }
        "settings.defaults" => {
            Ok(serde_json::to_value(settings::Settings::default())
                .expect("Settings is serializable"))
        }
        "settings.normalize" => {
            let settings = read_settings(params)?;
            serde_json::to_value(settings)
                .map_err(|error| DispatchError::invalid_params(error.to_string()))
        }
        "settings.push_history" => {
            let params = params_object(params)?;
            let mut settings = read_settings(&Value::Object(params.clone()))?;
            let input = required_string(params, "url")?;
            settings.url_history.retain(|item| item != input);
            settings.url_history.insert(0, input.to_owned());
            settings.url_history.truncate(settings::MAX_URL_HISTORY);
            settings.last_url = input.to_owned();
            serde_json::to_value(settings)
                .map_err(|error| DispatchError::invalid_params(error.to_string()))
        }
        "settings.clear_history" => {
            let mut settings = read_settings(params)?;
            settings.url_history.clear();
            serde_json::to_value(settings)
                .map_err(|error| DispatchError::invalid_params(error.to_string()))
        }
        "url.normalize" => {
            let params = params_object(params)?;
            let input = required_string(params, "input")?;
            Ok(json!({ "url": url::normalize_url(input) }))
        }
        "url.display" => {
            let params = params_object(params)?;
            let input = params
                .get("url")
                .and_then(Value::as_str)
                .ok_or_else(|| DispatchError::invalid_params("params.url must be a string"))?;
            Ok(json!({ "url": url::display_url(input) }))
        }
        "url.is_local_preview" => {
            let params = params_object(params)?;
            let input = required_string(params, "url")?;
            Ok(json!({ "local": url::is_local_preview_url(input) }))
        }
        "url.parse_opdev" => {
            let params = params_object(params)?;
            let input = required_string(params, "url")?;
            Ok(json!({ "url": url::parse_opdev_deep_link(input) }))
        }
        "url.guest_hash_mode" => {
            let params = params_object(params)?;
            let input = required_string(params, "url")?;
            Ok(json!({ "mode": url::guest_hash_mode(input) }))
        }
        "mock.normalize_rules" => {
            let params = params_object(params)?;
            let rules = params.get("rules").unwrap_or(&Value::Null);
            Ok(json!({ "rules": mock_rules::parse_mock_rules(rules) }))
        }
        "mock.match" => {
            let params = params_object(params)?;
            let rules = mock_rules::parse_mock_rules(params.get("rules").unwrap_or(&Value::Null));
            let method = required_string(params, "method")?;
            let call_params = params
                .get("params")
                .and_then(Value::as_object)
                .ok_or_else(|| DispatchError::invalid_params("params.params must be an object"))?;
            let hit = mock_rules::match_mock_rule(&rules, method, call_params);
            serde_json::to_value(hit)
                .map_err(|error| DispatchError::invalid_params(error.to_string()))
        }
        "jsapi.classify" => {
            let params = params_object(params)?;
            let method = required_string(params, "method")?;
            Ok(json!({
                "kind": match jsapi::classify(method) {
                    jsapi::HandlerKind::Main => "main",
                    jsapi::HandlerKind::Shell => "shell",
                    jsapi::HandlerKind::Mock => "mock",
                },
                "requiresRealAuth": jsapi::requires_real_auth(method)
            }))
        }
        _ => Err(DispatchError::method_not_found(method)),
    }
}

fn read_settings(params: &Value) -> Result<settings::Settings, DispatchError> {
    let params = params_object(params)?;
    let value = params
        .get("settings")
        .ok_or_else(|| DispatchError::invalid_params("params.settings is required"))?;
    let json = serde_json::to_string(value)
        .map_err(|error| DispatchError::invalid_params(error.to_string()))?;
    settings::Settings::from_json(&json).map_err(DispatchError::invalid_params)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(id: i32, method: &str, params: Value) -> String {
        json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }).to_string()
    }

    fn response(line: &str) -> Value {
        serde_json::from_str(line).unwrap()
    }

    #[test]
    fn device_profiles_preserve_wire_names_and_fractional_dpr() {
        let result = handle_line(&request(1, "devices.profiles", json!({})))
            .unwrap()
            .unwrap();
        let profiles = response(&result);
        let profiles = profiles["result"].as_array().unwrap();
        assert_eq!(profiles.len(), 28);
        let find = |id: &str| profiles.iter().find(|p| p["device"]["id"] == id).unwrap();
        let phone = find("iphone-17-pro");
        assert_eq!(phone["device"]["statusBarHeight"], 59);
        assert_eq!(phone["device"]["homeIndicator"], true);
        assert_eq!(phone["viewport"], json!({"width": 402, "height": 771}));
        assert_eq!(find("nexus-5x")["device"]["dpr"], 2.6);
        assert_eq!(
            find("pc-mac")["viewport"],
            json!({"width": 900, "height": 866})
        );
        for (lang, locale) in [("zh-CN", "zh_CN"), ("en-US", "en_US")] {
            let ua = phone["userAgents"][lang].as_str().unwrap();
            assert!(ua.contains(&format!("LarkLocale/{locale}")));
        }
    }

    #[test]
    fn device_profiles_reject_custom_input() {
        for params in [json!({"userAgent": "unexpected"}), json!([]), Value::Null] {
            let result = handle_line(&request(1, "devices.profiles", params))
                .unwrap()
                .unwrap();
            assert_eq!(response(&result)["error"]["code"], -32602);
            assert!(!result.contains("unexpected"));
        }
    }

    #[test]
    fn window_sizes_use_preset_ids_and_percentage_keys_without_screen_input() {
        let output = handle_line(&request(1, "window.sizes", json!({})))
            .unwrap()
            .unwrap();
        let table = &response(&output)["result"];
        assert_eq!(table.as_object().unwrap().len(), 28);
        assert_eq!(
            table["iphone-17-pro"]["75"],
            json!({
                "width": 1180, "height": 736, "minWidth": 959, "minHeight": 640
            })
        );
        for params in [json!({"bounds": "private"}), json!([]), Value::Null] {
            let output = handle_line(&request(1, "window.sizes", params))
                .unwrap()
                .unwrap();
            assert_eq!(response(&output)["error"]["code"], -32602);
            assert!(!output.contains("private"));
        }
    }

    #[test]
    fn mobile_preview_uses_only_the_supplied_ipv4() {
        let output = handle_line(&request(1, "preview.mobile", json!({
            "url": "http://app.localhost:3000", "appId": "cli", "useLanIp": true, "lanIp": "192.0.2.10"
        }))).unwrap().unwrap();
        assert_eq!(
            response(&output)["result"],
            json!({
                "schema": "lark://client/web?isDev=1&url=http%3A%2F%2F192.0.2.10%3A3000%2F&app_id=cli",
                "warnings": []
            })
        );
    }

    #[test]
    fn mobile_preview_rejects_invalid_parameters_without_echoing_them() {
        for params in [
            json!({}),
            json!(["private", null, true, null]),
            json!({"url": "private", "lanIp": "::1"}),
            json!({"url": "private", "lanIp": "192.0.2.1:3000"}),
            json!({"url": "private", "useLanIp": "1"}),
            json!({"url": "private", "appId": {}}),
            json!({"url": "private", "cookie": "private"}),
        ] {
            let output = handle_line(&request(1, "preview.mobile", params))
                .unwrap()
                .unwrap();
            assert_eq!(response(&output)["error"]["code"], -32602);
            assert!(!output.contains("private"));
        }
    }

    #[test]
    fn normalizes_url_and_returns_a_single_json_response() {
        let output = handle_line(&request(
            1,
            "url.normalize",
            json!({ "input": "localhost:5173" }),
        ))
        .unwrap()
        .unwrap();
        assert_eq!(response(&output)["result"]["url"], "http://localhost:5173");
        assert_eq!(response(&output)["id"], 1);
    }

    #[test]
    fn normalizes_settings_with_defaults_and_tolerant_mock_rules() {
        let output = handle_line(&request(
            2,
            "settings.normalize",
            json!({ "settings": { "mockRules": [{ "apiName": "showToast" }] } }),
        ))
        .unwrap()
        .unwrap();
        let value = response(&output);
        assert_eq!(
            value["result"]["deviceId"],
            larto_core::devices::DEFAULT_DEVICE_ID
        );
        assert_eq!(value["result"]["mockRules"][0]["apiName"], "showToast");
    }

    #[test]
    fn updates_settings_history_without_persisting_files() {
        let output = handle_line(&request(
            7,
            "settings.push_history",
            json!({ "settings": { "urlHistory": ["https://old.test"] }, "url": "https://new.test" }),
        ))
        .unwrap()
        .unwrap();
        assert_eq!(
            response(&output)["result"]["urlHistory"][0],
            "https://new.test"
        );
        assert_eq!(response(&output)["result"]["lastUrl"], "https://new.test");

        let output = handle_line(&request(
            8,
            "settings.clear_history",
            json!({ "settings": { "urlHistory": ["https://old.test"] } }),
        ))
        .unwrap()
        .unwrap();
        assert_eq!(response(&output)["result"]["urlHistory"], json!([]));
    }

    #[test]
    fn matches_mock_rules_and_keeps_auth_methods_real() {
        let rules = json!([{ "apiName": "showToast", "response": { "data": [{ "json": { "code": 7 } }] } }]);
        let output = handle_line(&request(
            3,
            "mock.match",
            json!({ "rules": rules, "method": "showToast", "params": {} }),
        ))
        .unwrap()
        .unwrap();
        assert_eq!(response(&output)["result"]["ok"], true);
        assert_eq!(response(&output)["result"]["payload"]["code"], 7);

        let output = handle_line(&request(
            4,
            "mock.match",
            json!({ "rules": [{ "apiName": "config" }], "method": "config", "params": {} }),
        ))
        .unwrap()
        .unwrap();
        assert!(response(&output)["result"].is_null());
    }

    #[test]
    fn exposes_guest_hash_mode_and_normalized_rule_shape() {
        let output = handle_line(&request(
            9,
            "url.guest_hash_mode",
            json!({ "url": "https://example.com/#mode=debug&x=1" }),
        ))
        .unwrap()
        .unwrap();
        assert_eq!(response(&output)["result"]["mode"], "debug");

        let output = handle_line(&request(
            10,
            "mock.normalize_rules",
            json!({ "rules": [{ "apiName": "showToast" }] }),
        ))
        .unwrap()
        .unwrap();
        assert_eq!(
            response(&output)["result"]["rules"][0]["apiName"],
            "showToast"
        );
    }

    #[test]
    fn notifications_do_not_write_to_stdout() {
        let line = json!({ "jsonrpc": "2.0", "method": "url.normalize", "params": { "input": "example.com" } }).to_string();
        assert!(handle_line(&line).unwrap().is_none());
    }

    #[test]
    fn reports_standard_method_and_parameter_errors() {
        let output = handle_line(&request(5, "unknown", json!({})))
            .unwrap()
            .unwrap();
        assert_eq!(response(&output)["error"]["code"], -32601);
        let output = handle_line(&request(6, "url.normalize", json!({})))
            .unwrap()
            .unwrap();
        assert_eq!(response(&output)["error"]["code"], -32602);
        let output = handle_line("{").unwrap().unwrap();
        assert_eq!(response(&output)["error"]["code"], -32700);
    }
}

#[cfg(test)]
mod http_tests {
    use super::*;

    fn rpc(method: &str, params: Value) -> Value {
        let line = json!({"jsonrpc":"2.0", "id":1, "method":method, "params":params});
        serde_json::from_str(&handle_line(&line.to_string()).unwrap().unwrap()).unwrap()
    }

    #[test]
    fn passport_routes_and_headers_are_specific_to_the_selected_brand() {
        for (env, domain, locale) in [
            ("feishu", "feishu.cn", "zh-CN"),
            ("lark", "larksuite.com", "en-US"),
        ] {
            for (op, method, path) in [
                ("user", "GET", "/accounts/web/user?app_id=7"),
                ("switch", "POST", "/accounts/web/switch"),
                ("web_list", "POST", "/accounts/security/user/web_list"),
                ("user_center", "POST", "/accounts/security/user/user_center"),
            ] {
                let reply = rpc(
                    "http.prepare",
                    json!({
                        "method":method, "version":"0.2.2", "hasBody":method=="POST",
                        "passport":{"operation":op,"env":env,"locale":locale}
                    }),
                );
                let plan = &reply["result"];
                assert_eq!(plan["url"], format!("https://passport.{domain}{path}"));
                assert_eq!(plan["method"], method);
                assert_eq!(plan["timeoutMs"], 15000);
                let headers = &plan["headers"];
                assert_eq!(headers["X-App-Id"], "7");
                assert_eq!(headers["Accept-Language"], locale);
                assert_eq!(headers["X-Locale"], locale);
                assert_eq!(headers["User-Agent"], "opdev-ide/0.2.2 Larto");
                assert_eq!(headers.get("Content-Type").is_some(), method == "POST");
                assert!(headers.get("Cookie").is_none());
                if matches!(op, "user" | "switch") {
                    assert!(plan.get("body").is_none());
                } else {
                    assert_eq!(plan["body"], json!({"app_id":7}));
                }
            }
        }
    }

    #[test]
    fn verify_preserves_timestamp_type_and_api_order_without_secrets() {
        for timestamp in [json!(123), json!("000123")] {
            let reply = rpc(
                "openapi.prepare",
                json!({
                    "version":"test","env":"feishu","action":{
                        "operation":"config","appId":"cli_a","timestamp":timestamp,"jsApiList":["b","a"]
                    }
                }),
            );
            let plan = &reply["result"];
            assert_eq!(plan["url"], "https://open.feishu.cn/openapi/jssdk/verify");
            assert_eq!(
                plan["body"],
                json!({"app_id":"cli_a","timestamp":timestamp,"js_api_list":["b","a"]})
            );
            assert!(plan["headers"].get("X-Session-ID").is_none());
        }
    }

    #[test]
    fn auth_and_preview_use_distinct_operations_and_explicit_scope_order() {
        for (op, path, method, body) in [
            (
                "requestAuthCode",
                "open-platform/api/LoginH5",
                "POST",
                json!({"appid":"cli_a"}),
            ),
            (
                "requestAccess",
                "authen/v1/get_auth_info_inner",
                "POST",
                json!({"app_id":"cli_a","scope":"b a b","open_app_type":2}),
            ),
            (
                "confirmAccess",
                "authen/v1/confirm_inner",
                "POST",
                json!({"app_id":"cli_a","scope":"b a b","open_app_type":2}),
            ),
            (
                "pushPcPreview",
                "miniprogram/api/v4/h5/push_preview",
                "PUT",
                json!({"app_id":""}),
            ),
        ] {
            let mut action = json!({"operation":op});
            if op != "pushPcPreview" {
                action["appId"] = json!("cli_a");
            }
            if op.ends_with("Access") {
                action["scopeList"] = json!(["b", "a", "b"]);
            }
            let reply = rpc(
                "openapi.prepare",
                json!({"version":"test","env":"lark","action":action}),
            );
            let plan = &reply["result"];
            assert_eq!(plan["url"], format!("https://open.larksuite.com/{path}"));
            assert_eq!(plan["method"], method);
            assert_eq!(plan["body"], body);
            assert_eq!(plan["headers"]["X-Device-Info"], "platform=websdk");
        }
    }

    #[test]
    fn rejects_arbitrary_targets_credentials_and_invalid_methods_without_echoing_them() {
        let http = json!({"version":"test","method":"GET","hasBody":false});
        let mut extra = http.clone();
        extra["cookie"] = json!("private-value");
        let mut wrong = http.clone();
        wrong["passport"] = json!({"env":"feishu","operation":"switch","locale":"en-US"});
        for params in [
            extra,
            wrong,
            json!({"version":"test","method":"DELETE","hasBody":false}),
        ] {
            let reply = rpc("http.prepare", params);
            assert_eq!(reply["error"]["code"], -32602);
            assert!(!reply.to_string().contains("private-value"));
        }
        for action in [
            json!({"operation":"requestAuthCode","appId":"a","sessionid":"private-value"}),
            json!({"operation":"requestAccess","appId":"a","scopeList":[],"url":"private-value"}),
            json!({"operation":"private-value"}),
        ] {
            let reply = rpc(
                "openapi.prepare",
                json!({"version":"test","env":"feishu","action":action}),
            );
            assert_eq!(reply["error"]["code"], -32602);
            assert!(!reply.to_string().contains("private-value"));
        }
    }
}
