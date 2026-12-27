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
mod mock_probe;
pub use mock_probe::run_filter_worker;
mod preview_check;
mod saved_files;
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

pub fn handle_saved_files_line_in(
    line: &str,
    profile: Option<&Path>,
) -> Result<Option<String>, String> {
    handle_with(line, profile, saved_files::dispatch)
}

/// The short-lived connection check has neither profile access nor a shared queue.
pub fn handle_preview_line_in(
    line: &str,
    _profile: Option<&Path>,
) -> Result<Option<String>, String> {
    handle_with(line, None, preview_check::dispatch)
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
        "jsapi.routes" if params == &json!({"navigation": true}) => {
            Ok(json!(jsapi::NAVIGATION_ROUTES))
        }
        "system.ping"
        | "devices.profiles"
        | "devices.search_index"
        | "devices.orientations"
        | "devices.system_info"
        | "network.connectivity"
        | "network.limit_presets"
        | "network.profiles"
        | "location.policy"
        | "devices.compass"
        | "devices.accelerometer"
        | "devices.backlight"
        | "location.updates"
        | "permissions.policy"
        | "window.sizes"
        | "window.shortcuts"
        | "window.fit_steps"
        | "jsapi.catalog"
        | "jsapi.routes"
        | "jsapi.feedback"
        | "jsapi.image_formats" => {
            if !params_object(params)?.is_empty() {
                return Err(DispatchError::invalid_params("expected empty params"));
            }
            let snapshot = match method {
                "system.ping" => Ok(Value::from("pong")),
                "jsapi.catalog" => serde_json::to_value(jsapi::catalog()),
                "jsapi.routes" => serde_json::to_value(jsapi::ROUTES),
                "jsapi.feedback" => Ok(jsapi::feedback()),
                "jsapi.image_formats" => serde_json::to_value(jsapi::IMAGE_FORMATS),
                "window.sizes" => serde_json::to_value(window::sizes()),
                "window.shortcuts" => serde_json::to_value(window::shortcuts()),
                "window.fit_steps" => serde_json::to_value(window::fit_steps()),
                "devices.search_index" => serde_json::to_value(larto_core::device_search::index()),
                "devices.system_info" => Ok(devices::system_info()),
                "devices.orientations" => Ok(devices::orientations()),
                "permissions.policy" => Ok(larto_core::permissions::policy()),
                "devices.compass" => Ok(devices::compass()),
                "devices.accelerometer" => Ok(devices::accelerometer()),
                "devices.backlight" => Ok(devices::backlight()),
                "location.updates" => Ok(larto_core::location::updates()),
                "location.policy" => Ok(larto_core::location::policy()),
                "network.connectivity" => serde_json::to_value(larto_core::network::connectivity()),
                "network.limit_presets" => {
                    serde_json::to_value(larto_core::network::limit_presets())
                }
                "network.profiles" => serde_json::to_value(larto_core::network::profiles()),
                _ => serde_json::to_value(devices::profiles()),
            };
            Ok(snapshot.expect("startup tables are serializable"))
        }
        "devices.languages" => {
            let invalid = || DispatchError::invalid_params("invalid system locale");
            params_object(params)?;
            let input = serde_json::from_value(params.clone()).map_err(|_| invalid())?;
            let profiles = larto_core::languages::profiles(input).ok_or_else(invalid)?;
            Ok(serde_json::to_value(profiles).expect("language profiles are serializable"))
        }
        "devices.custom" => {
            let invalid = || DispatchError::invalid_params("invalid custom devices");
            if params_object(params)?.len() != 1 {
                return Err(invalid());
            }
            let input = &params["devices"];
            let devices = devices::custom_devices(input);
            if input.as_array().map(Vec::len) != Some(devices.len()) {
                return Err(invalid());
            }
            devices::custom_profiles(&devices)
                .map(Value::Array)
                .ok_or_else(invalid)
        }
        "devices.custom_fit" => {
            #[derive(serde::Deserialize)]
            #[serde(deny_unknown_fields)]
            struct Fit {
                device: devices::CustomDevice,
                width: u32,
                height: u32,
            }
            let invalid = || DispatchError::invalid_params("invalid custom device canvas");
            let input: Fit = serde_json::from_value(params.clone()).map_err(|_| invalid())?;
            input
                .device
                .fit(input.width, input.height)
                .map(Value::from)
                .ok_or_else(invalid)
        }
        "devices.fit_zoom" => {
            params_object(params)?;
            let canvas = serde_json::from_value(params.clone())
                .map_err(|_| DispatchError::invalid_params("invalid simulator canvas"))?;
            devices::fit_zoom(canvas)
                .map(Value::from)
                .ok_or_else(|| DispatchError::invalid_params("unsupported simulator canvas"))
        }
        "site_data.inventory" => {
            let invalid = || DispatchError::invalid_params("invalid storage measurements");
            params_object(params)?;
            let input: larto_core::site_data::Inventory =
                serde_json::from_value(params.clone()).map_err(|_| invalid())?;
            Ok(json!(input.usage().ok_or_else(invalid)?))
        }
        "site_data.plan" => {
            let invalid = || DispatchError::invalid_params("invalid site data selection");
            params_object(params)?;
            let selection = serde_json::from_value(params.clone()).map_err(|_| invalid())?;
            let plan = larto_core::site_data::plan(selection).ok_or_else(invalid)?;
            Ok(serde_json::to_value(plan).expect("site data plan is serializable"))
        }
        "scan.decode" => {
            params_object(params)?;
            let frame = serde_json::from_value(params.clone())
                .map_err(|_| DispatchError::invalid_params("invalid scan frame"))?;
            let code = larto_core::scan::decode(frame).map_err(DispatchError::invalid_params)?;
            Ok(serde_json::to_value(code).expect("scan result is serializable"))
        }
        "proxy.compare" => {
            let invalid = || DispatchError::invalid_params("invalid proxy observations");
            params_object(params)?;
            let observations: larto_core::proxy::Observations =
                serde_json::from_value(params.clone()).map_err(|_| invalid())?;
            let summary = observations.compare().ok_or_else(invalid)?;
            Ok(serde_json::to_value(summary).expect("proxy comparison is serializable"))
        }
        "proxy.plan" | "proxy.startup" => {
            let map = params_object(params)?;
            if map.len() != 3
                || !["mode", "url", "bypass"]
                    .iter()
                    .all(|k| map.get(*k).is_some_and(Value::is_string))
            {
                return Err(DispatchError::invalid_params("invalid proxy parameters"));
            }
            let proxy = serde_json::from_value(params.clone())
                .map_err(|_| DispatchError::invalid_params("invalid proxy parameters"))?;
            if method == "proxy.startup" {
                let plans =
                    larto_core::proxy::startup(proxy).map_err(DispatchError::invalid_params)?;
                return Ok(serde_json::to_value(plans).expect("proxy plans are serializable"));
            }
            let plan = larto_core::proxy::plan(proxy).map_err(DispatchError::invalid_params)?;
            Ok(serde_json::to_value(plan).expect("proxy config is serializable"))
        }
        "passport.tenant_plan" => {
            let invalid = || DispatchError::invalid_params("invalid tenant rows");
            let map = params_object(params)?;
            let rows: Vec<[usize; 3]> = map
                .get("rows")
                .filter(|r| map.len() == 1 && r.as_array().is_some_and(|a| a.len() <= 4096))
                .and_then(|r| serde_json::from_value(r.clone()).ok())
                .ok_or_else(invalid)?;
            let selected = larto_core::tenants::plan(&rows).ok_or_else(invalid)?;
            Ok(json!(selected))
        }
        "passport.login_routes" => {
            if !params_object(params)?.is_empty() {
                return Err(DispatchError::invalid_params("unexpected login parameters"));
            }
            Ok(http::login_routes())
        }
        "preview.pc_failure" => {
            let input = params_object(params)?;
            let failure = input
                .get("issue")
                .filter(|v| input.len() == 1 && (v.is_string() || v.is_u64()))
                .and_then(|v| serde_json::from_value(v.clone()).ok())
                .and_then(preview::pc_failure)
                .ok_or_else(|| DispatchError::invalid_params("invalid preview failure"))?;
            Ok(json!(failure))
        }
        "preview.lan_plan" => {
            let map = params_object(params)?;
            let rows: Vec<(u16, bool)> = map
                .get("rows")
                .filter(|r| map.len() == 1 && r.as_array().is_some_and(|a| a.len() <= 256))
                .and_then(|r| serde_json::from_value(r.clone()).ok())
                .ok_or_else(|| DispatchError::invalid_params("invalid LAN candidates"))?;
            Ok(json!(preview::lan_plan(&rows)))
        }
        "preview.qr" => {
            let map = params_object(params)?;
            let symbol = map
                .get("schema")
                .and_then(Value::as_str)
                .filter(|_| map.len() == 1)
                .and_then(preview::qr)
                .ok_or_else(|| DispatchError::invalid_params("invalid QR input"))?;
            Ok(serde_json::to_value(symbol).expect("QR symbol is serializable"))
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
        "settings.load" | "settings.save" | "settings.save_checked" | "logs.append" => {
            storage::dispatch(profile, method, params_object(params)?)
        }
        "settings.defaults" => {
            Ok(serde_json::to_value(settings::Settings::default())
                .expect("Settings is serializable"))
        }
        "window.devtools_bounds" => {
            let input = serde_json::from_value(params.clone()).map_err(|_| {
                DispatchError::invalid_params(
                    "expected inspector display area and optional previous bounds",
                )
            })?;
            window::inspector_bounds(input)
                .map(|bounds| json!(bounds))
                .ok_or_else(|| DispatchError::invalid_params("invalid inspector bounds"))
        }
        "window.toolbar" => {
            let input = params_object(params)?;
            let actions = larto_core::toolbar::normalize(&params["actions"]);
            if input.len() != 1 || params["actions"] != json!(actions) {
                return Err(DispatchError::invalid_params(
                    "expected ordered toolbar actions",
                ));
            }
            Ok(json!(larto_core::toolbar::plan(&actions)))
        }
        "settings.normalize" => {
            let settings = read_settings(params)?;
            serde_json::to_value(settings)
                .map_err(|error| DispatchError::invalid_params(error.to_string()))
        }
        "settings.edit_address" => {
            let input = serde_json::from_value(params.clone())
                .map_err(|_| DispatchError::invalid_params("invalid address edit"))?;
            larto_core::addresses::edit(input).map_err(DispatchError::invalid_params)
        }
        "settings.push_history" => {
            let params = params_object(params)?;
            let mut settings = read_settings(&Value::Object(params.clone()))?;
            let input = required_string(params, "url")?;
            settings
                .push_history(input)
                .map_err(DispatchError::invalid_params)?;
            serde_json::to_value(settings)
                .map_err(|error| DispatchError::invalid_params(error.to_string()))
        }
        "settings.clear_history" => {
            let mut settings = read_settings(params)?;
            settings.url_history.clear();
            if params.get("clearLastUrl").and_then(Value::as_bool) == Some(true) {
                settings.last_url.clear();
            }
            serde_json::to_value(settings)
                .map_err(|error| DispatchError::invalid_params(error.to_string()))
        }
        "url.inspect" => {
            let input = params_object(params)?
                .get("input")
                .and_then(Value::as_str)
                .ok_or_else(|| DispatchError::invalid_params("params.input must be a string"))?;
            Ok(match url::inspect_address(input) {
                Ok(url) => json!({ "url": url }),
                Err(error) => json!({ "error": error }),
            })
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
        "network.custom" => {
            params_object(params)?;
            let invalid = || DispatchError::invalid_params("invalid traffic limits");
            let request: larto_core::network::CustomProfile =
                serde_json::from_value(params.clone()).map_err(|_| invalid())?;
            Ok(json!(request.conditions().ok_or_else(invalid)?))
        }
        "network.timing" => {
            params_object(params)?;
            let invalid = || DispatchError::invalid_params("invalid navigation timing");
            let request: larto_core::network::timing::Navigation =
                serde_json::from_value(params.clone()).map_err(|_| invalid())?;
            Ok(json!(request.analyze().ok_or_else(invalid)?))
        }
        "activity.summary" => {
            let map = params_object(params)?;
            let invalid = || DispatchError::invalid_params("invalid activity selection");
            // Serde also accepts missing Option fields, positional structs and
            // externally tagged enums. Match the shell's JSON object contract.
            let events = params["events"].as_array().ok_or_else(invalid)?;
            if !map.contains_key("reference") || !events.iter().all(|row| row["source"].is_string())
            {
                return Err(invalid());
            }
            let selection: larto_core::activity::Selection =
                serde_json::from_value(params.clone()).map_err(|_| invalid())?;
            Ok(json!(selection.summarize().ok_or_else(invalid)?))
        }
        "activity.timeline" => {
            params_object(params)?;
            let invalid = || DispatchError::invalid_params("invalid activity timeline");
            let snapshot: larto_core::activity::Snapshot =
                serde_json::from_value(params.clone()).map_err(|_| invalid())?;
            Ok(json!(snapshot.analyze().ok_or_else(invalid)?))
        }
        "network.sockets" => {
            params_object(params)?;
            let invalid = || DispatchError::invalid_params("invalid socket traffic");
            let frames = params["frames"].as_array().ok_or_else(invalid)?;
            if frames.len() > 300 || !frames.iter().all(Value::is_object) {
                return Err(invalid());
            }
            if let Some(filter) = params.get("filter") {
                if !filter["direction"].is_string()
                    || !filter["kind"].is_string()
                    || filter["opcodes"].as_array().map(Vec::len) != Some(frames.len())
                    || filter["eligible"].as_array().map(Vec::len) != Some(frames.len())
                {
                    return Err(invalid());
                }
            }
            let traffic: larto_core::sockets::Traffic =
                serde_json::from_value(params.clone()).map_err(|_| invalid())?;
            Ok(json!(traffic.analyze().ok_or_else(invalid)?))
        }
        "network.selection" => {
            params_object(params)?;
            let invalid = || DispatchError::invalid_params("invalid network selection");
            let selection: larto_core::network::selection::Selection =
                serde_json::from_value(params.clone()).map_err(|_| invalid())?;
            Ok(json!(selection.analyze().ok_or_else(invalid)?))
        }
        "network.origins" => {
            params_object(params)?;
            let invalid = || DispatchError::invalid_params("invalid network origin groups");
            let request: larto_core::network::origins::Batch =
                serde_json::from_value(params.clone()).map_err(|_| invalid())?;
            Ok(json!(request.analyze().ok_or_else(invalid)?))
        }
        "network.compare" => {
            params_object(params)?;
            let invalid = || DispatchError::invalid_params("invalid network comparison");
            let request: larto_core::network::compare::Comparison =
                serde_json::from_value(params.clone()).map_err(|_| invalid())?;
            Ok(json!(request.compare().ok_or_else(invalid)?))
        }
        "network.analyze" => {
            params_object(params)?;
            let invalid = || DispatchError::invalid_params("invalid network snapshot");
            let request: larto_core::network::Snapshot =
                serde_json::from_value(params.clone()).map_err(|_| invalid())?;
            Ok(json!(request.analyze().ok_or_else(invalid)?))
        }
        "capture.workspace" => {
            params_object(params)?;
            let invalid = || DispatchError::invalid_params("invalid workspace geometry");
            let request: larto_core::capture::Workspace =
                serde_json::from_value(params.clone()).map_err(|_| invalid())?;
            Ok(json!(request.placement().ok_or_else(invalid)?))
        }
        "capture.plan" => {
            params_object(params)?;
            let request: larto_core::capture::Request = serde_json::from_value(params.clone())
                .map_err(|_| DispatchError::invalid_params("invalid capture dimensions"))?;
            Ok(json!(request.plan()))
        }
        "files.plan" => {
            params_object(params)?;
            let request: larto_core::files::Request = serde_json::from_value(params.clone())
                .map_err(|_| DispatchError::invalid_params("invalid file metadata"))?;
            Ok(request.plan())
        }
        "jsapi.preview_size" => {
            params_object(params)?;
            let request: jsapi::PreviewRequest = serde_json::from_value(params.clone())
                .map_err(|_| DispatchError::invalid_params("invalid preview dimensions"))?;
            Ok(json!(request.size()))
        }
        "jsapi.exit_plan" => {
            params_object(params)?;
            let request: jsapi::ExitRequest = serde_json::from_value(params.clone())
                .map_err(|_| DispatchError::invalid_params("invalid page exit options"))?;
            Ok(json!(request.plan()))
        }
        "console.analyze" => {
            params_object(params)?;
            let invalid = || DispatchError::invalid_params("invalid console snapshot");
            let snapshot: larto_core::console::Snapshot =
                serde_json::from_value(params.clone()).map_err(|_| invalid())?;
            Ok(json!(snapshot.analyze().ok_or_else(invalid)?))
        }
        "jsapi.summary" => {
            params_object(params)?;
            let invalid = || DispatchError::invalid_params("invalid JSAPI summary");
            let snapshot: larto_core::jsapi_diagnostics::summary::Snapshot =
                serde_json::from_value(params.clone()).map_err(|_| invalid())?;
            Ok(json!(snapshot.summarize().ok_or_else(invalid)?))
        }
        "jsapi.analyze" => {
            params_object(params)?;
            let invalid = || DispatchError::invalid_params("invalid JSAPI snapshot");
            let request: larto_core::jsapi_diagnostics::Snapshot =
                serde_json::from_value(params.clone()).map_err(|_| invalid())?;
            Ok(json!(request.analyze().ok_or_else(invalid)?))
        }
        "jsapi.mock_batch" => {
            params_object(params)?;
            let invalid = || DispatchError::invalid_params("invalid mock batch identifiers");
            let batch: jsapi::MockBatch =
                serde_json::from_value(params.clone()).map_err(|_| invalid())?;
            Ok(json!(batch.plan().ok_or_else(invalid)?))
        }
        "jsapi.mock_edit" => {
            params_object(params)?;
            let invalid = || DispatchError::invalid_params("invalid mock edit headers");
            let request: jsapi::MockEditRequest =
                serde_json::from_value(params.clone()).map_err(|_| invalid())?;
            Ok(json!(request.plan().ok_or_else(invalid)?))
        }
        "jsapi.mock_plan" => {
            params_object(params)?;
            let request: jsapi::MockPlanRequest = serde_json::from_value(params.clone())
                .map_err(|_| DispatchError::invalid_params("invalid mock rule headers"))?;
            Ok(json!(request.plan()))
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
            let rows = mock_rules::candidates(
                &rules,
                method,
                params.get("origin").and_then(Value::as_str),
            );
            let hit = mock_probe::select(&rows, call_params)?.map(mock_rules::hit);
            serde_json::to_value(hit)
                .map_err(|error| DispatchError::invalid_params(error.to_string()))
        }
        "jsapi.classify" => {
            let params = params_object(params)?;
            let method = required_string(params, "method")?;
            Ok(json!({
                "kind": jsapi::classify(method),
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
    fn socket_stats_accept_only_anonymous_metadata() {
        let frame = json!({"slot":0,"sent":true,"bytes":3,"offsetMs":0});
        let valid = json!({"connections":1,"frames":[frame]});
        assert_eq!(
            call("network.sockets", valid.clone())["result"]["streams"][0]["sentBytes"],
            3
        );
        let mut private = valid;
        private["frames"][0]["payloadData"] = json!("private-sentinel");
        for input in [
            private,
            json!({"connections":1,"frames":[[0,0,true,3]]}),
            json!({"connections":1,"frames":[],"url":"private-sentinel"}),
            json!({"connections":1,"frames":vec![frame;301]}),
        ] {
            let result = call("network.sockets", input);
            assert_eq!(result["error"]["code"], -32602);
            assert!(!result.to_string().contains("private-sentinel"));
        }
    }

    #[test]
    fn filters_are_strict_and_cannot_forward_queries() {
        let input = json!({"connections":1,"frames":[{"slot":0,"sent":true,"bytes":15,"offsetMs":0}],"filter":{"direction":"sent","kind":"text","minBytes":10,"opcodes":[1],"eligible":[true]}});
        assert_eq!(
            call("network.sockets", input.clone())["result"]["selection"],
            json!([{"rows":[0],"bytes":15}])
        );
        for (field, value) in [
            ("query", json!("private-sentinel")),
            ("direction", json!({"all":null})),
            ("kind", json!("bad")),
            ("opcodes", json!([16])),
            ("eligible", json!([1])),
            ("eligible", json!([])),
            ("minBytes", json!(-1)),
        ] {
            let mut bad = input.clone();
            bad["filter"][field] = value;
            let reply = call("network.sockets", bad);
            assert_eq!(reply["error"]["code"], -32602);
            assert!(!reply.to_string().contains("private-sentinel"));
        }
    }

    #[test]
    fn activity_summary_only_accepts_relative_samples_and_positions() {
        let event = json!({"source":"network","offsetMs":-10,"durationMs":10,"problem":true});
        let input = json!({"events":[event.clone()],"selected":0,"reference":0});
        assert_eq!(
            call("activity.summary", input.clone())["result"],
            json!({"keyRows":[0],"crossing":0,"problems":1,"counts":[0,1,0]})
        );
        let mut missing = input.clone();
        missing.as_object_mut().unwrap().remove("reference");
        assert_eq!(call("activity.summary", missing)["error"]["code"], -32602);
        for (path, value) in [
            ("/selected", json!(1)),
            ("/reference", json!(-1)),
            ("/events", json!([])),
            ("/events/0/offsetMs", json!(1)),
            ("/events/0/problem", json!(1)),
            ("/events/0/source", json!("console")),
            ("/events/0/source", json!({"network":null})),
            ("/events/0", json!(["network", -10, 10, true])),
            ("/events/0/durationMs", json!(9007199254740992u64)),
        ] {
            let mut bad = input.clone();
            *bad.pointer_mut(path).unwrap() = value;
            assert_eq!(call("activity.summary", bad)["error"]["code"], -32602);
        }
        for field in ["label", "detail", "id", "url", "time", "method", "code"] {
            let mut bad = input.clone();
            bad["events"][0][field] = json!("private");
            let reply = call("activity.summary", bad);
            assert_eq!(reply["error"]["code"], -32602);
            assert!(!reply.to_string().contains("private"));
        }
    }

    #[test]
    fn startup_panel_is_independent_of_dock_visibility_and_history() {
        let legacy = call(
            "settings.normalize",
            json!({"settings":{"showDevTools":false}}),
        );
        assert_eq!(legacy["result"]["startupPanel"], "devtools");
        for panel in ["devtools", "jsapi", "network", "console"] {
            let input = json!({"showDevTools":false, "startupPanel":panel});
            let reply = call("settings.normalize", json!({"settings":input}));
            assert_eq!(reply["result"]["startupPanel"], panel);
            let next = call(
                "settings.push_history",
                json!({"settings":reply["result"],"url":"https://example.org/"}),
            );
            assert_eq!(next["result"]["startupPanel"], panel);
            assert_eq!(next["result"]["showDevTools"], false);
        }
        for invalid in [json!("unknown"), json!(null), json!(false), json!(0)] {
            let result = call(
                "settings.normalize",
                json!({"settings":{"startupPanel":invalid}}),
            );
            assert_eq!(result["error"]["code"], -32602);
        }
    }

    #[test]
    fn launch_preference_is_independent_of_address_history() {
        let saved = "http://localhost:5173/current";
        let old = call("settings.normalize", json!({"settings":{"lastUrl":saved}}));
        assert_eq!(old["result"]["reopenLastUrl"], true);
        let input = json!({"reopenLastUrl":false,"lastUrl":saved});
        let updated = call(
            "settings.push_history",
            json!({"settings":input,"url":"https://example.org/new"}),
        );
        assert_eq!(updated["result"]["reopenLastUrl"], false);
        assert_eq!(updated["result"]["lastUrl"], "https://example.org/new");
        let clear = call(
            "settings.clear_history",
            json!({"settings":input,"clearLastUrl":true}),
        );
        assert_eq!(clear["result"]["reopenLastUrl"], false);
        assert_eq!(clear["result"]["lastUrl"], "");
    }

    #[test]
    fn jsapi_image_formats_are_static_and_platform_specific() {
        let call = |params| {
            response(
                &handle_line(&request(1, "jsapi.image_formats", params))
                    .unwrap()
                    .unwrap(),
            )
        };
        let result = call(json!({}));
        let rows = result["result"].as_array().unwrap();
        assert_eq!(rows.len(), 5);
        let supported = |platform| {
            rows.iter()
                .filter(|row| {
                    row["platforms"]
                        .as_array()
                        .unwrap()
                        .contains(&json!(platform))
                })
                .map(|row| row["extension"].as_str().unwrap())
                .collect::<Vec<_>>()
        };
        assert_eq!(supported("ios"), ["png", "jpg", "gif"]);
        assert_eq!(supported("android"), ["png", "jpg", "gif", "webp"]);
        assert_eq!(supported("pc"), ["png", "jpg", "gif", "webp", "bmp"]);
        assert_eq!(call(json!({"header": {}}))["error"]["code"], -32602);
    }

    #[test]
    fn jsapi_snapshot_is_bounded_and_rejects_data_fields() {
        let call = |calls| {
            response(
                &handle_line(&request(1, "jsapi.analyze", json!({"calls": calls})))
                    .unwrap()
                    .unwrap(),
            )
        };
        let row = json!({"route":"auth", "state":"pending", "current":true, "errorCode":null});
        assert_eq!(call(vec![row.clone(); 300])["result"]["auth"], 300);
        assert_eq!(call(vec![row.clone(); 301])["error"]["code"], -32602);
        let mut extra = row;
        extra["params"] = json!("do not echo");
        let failure = call(vec![extra]);
        assert_eq!(failure["error"]["code"], -32602);
        assert!(!failure.to_string().contains("do not echo"));
    }

    fn call(method: &str, params: Value) -> Value {
        response(&handle_line(&request(1, method, params)).unwrap().unwrap())
    }

    #[test]
    fn rejects_raw_or_misplaced_auth_diagnostics() {
        for (field, value) in [
            ("signClock", json!(1700000000000_i64)),
            ("signClock", json!(-12)),
            ("signClock", json!(12)),
            ("signClock", json!(1.2)),
            ("signClock", json!("private")),
            ("signChange", json!("https://private.invalid")),
            ("nonTextState", json!(true)),
        ] {
            let mut row = json!({"route":"config","state":"failed","current":true});
            row[field] = value;
            let result = call("jsapi.analyze", json!({"calls":[row]}));
            assert_eq!(result["error"]["code"], -32602);
            assert!(!result.to_string().contains("private"));
        }
        for row in [
            json!({"route":"auth","state":"failed","authFlow":"access","current":true,"errorCode":20047,"authStop":"private"}),
            json!({"route":"auth","state":"ok","authFlow":"access","current":true,"errorCode":20047,"authStop":"timeout"}),
            json!({"route":"auth","state":"failed","authFlow":"access","current":true,"errorCode":99991691,"authStop":"refused"}),
            json!({"route":"auth","state":"failed","authFlow":"code","current":true,"errorCode":20047,"authStop":"refused"}),
            json!({"route":"config","state":"failed","current":true,"errorCode":20047,"authStop":"timeout"}),
            json!({"route":"rule","state":"failed","current":true,"errorCode":20047,"authStop":"inactive"}),
            json!({"route":"config","state":"failed","current":true,"appKeyIssue":"conflict"}),
            json!({"route":"rule","state":"failed","current":true,"appKeyIssue":"case"}),
            json!({"route":"auth","authFlow":"access","state":"failed","current":true,"appKeyIssue":"private"}),
            json!({"route":"rule","state":"ok","current":true,"signClock":"seconds"}),
            json!({"route":"auth","authFlow":"code","state":"ok","current":true,"nonTextState":true}),
            json!({"route":"auth","authFlow":"access","state":"ok","current":true,"signChange":"path"}),
        ] {
            assert_eq!(
                call("jsapi.analyze", json!({"calls":[row]}))["error"]["code"],
                -32602
            );
        }
    }

    #[test]
    fn address_edits_preserve_the_destination_and_respect_startup_privacy() {
        let url = "https://dev.test/p?q=a+b#tab";
        let edit = |input| call("settings.edit_address", input);
        let saved = edit(json!({"action":"save","url":url,"name":" Dev ","bookmarks":[]}));
        let list = &saved["result"]["bookmarks"];
        assert_eq!(list, &json!([{"name":"Dev","url":url}]));
        let renamed =
            edit(json!({"action":"save","url":url,"name":"Test","previous":url,"bookmarks":list}));
        assert_eq!(renamed["result"]["bookmarks"][0]["name"], "Test");
        let removed = edit(json!({"action":"unpin","url":url,"bookmarks":list}));
        assert_eq!(removed["result"], json!({"bookmarks":[]}));
        for invalid in [url, "https://do-not-echo@example.org/"] {
            let result =
                edit(json!({"action":"save","url":invalid,"name":"Other","bookmarks":list}));
            assert_eq!(result["error"]["code"], -32602);
            assert!(!result.to_string().contains("do-not-echo"));
        }
        let settings = json!({"bookmarks":list,"urlHistory":[url],"lastUrl":url});
        let clear = |flag| {
            call(
                "settings.clear_history",
                json!({"settings":settings,"clearLastUrl":flag}),
            )
        };
        assert_eq!(clear(false)["result"]["lastUrl"], url);
        let cleared = clear(true);
        assert_eq!(cleared["result"]["bookmarks"], *list);
        assert_eq!(cleared["result"]["urlHistory"], json!([]));
        assert_eq!(cleared["result"]["lastUrl"], "");
    }

    #[test]
    fn proxy_plan_only_accepts_settings_and_hides_invalid_input() {
        let mut input = json!({"mode":"manual","url":" http://localhost:8080/ ","bypass":"<local>; *.example.test"});
        assert_eq!(
            call("proxy.plan", input.clone())["result"],
            json!({"mode":"fixed_servers","proxyRules":"http://localhost:8080","proxyBypassRules":"<local>,*.example.test"})
        );
        for mode in ["none", "system"] {
            input["mode"] = json!(mode);
            assert_eq!(
                call("proxy.plan", input.clone())["result"],
                json!({"mode": if mode=="none" {"direct"} else {"system"}})
            );
        }
        input["url"] = json!("http://private:secret@proxy.test");
        let reply = call("proxy.plan", input.clone());
        assert_eq!(reply["error"]["code"], -32602);
        assert!(!reply.to_string().contains("secret"));
        assert_eq!(
            call("settings.normalize", json!({"settings":{"proxy":input}}))["error"]["code"],
            -32602
        );
        assert_eq!(
            call(
                "proxy.plan",
                json!({"mode":"none","url":"","bypass":"","origin":"invalid"})
            )["error"]["code"],
            -32602
        );
    }

    #[test]
    fn startup_plans_do_not_repeat_system_or_echo_invalid_rules() {
        for (mode, url, expected) in [
            ("system", "cache:1234", json!([{"mode":"system"}])),
            ("none", "", json!([{"mode":"direct"},{"mode":"system"}])),
            (
                "manual",
                "localhost:8888/",
                json!([{"mode":"fixed_servers","proxyRules":"localhost:8888","proxyBypassRules":"<local>"},{"mode":"system"}]),
            ),
        ] {
            let result = call(
                "proxy.startup",
                json!({"mode":mode,"url":url,"bypass":"<local>"}),
            );
            assert_eq!(result["result"], expected);
        }
        for params in [
            json!({"mode":"manual","url":"user:private@host","bypass":""}),
            json!({"mode":"manual","url":"host","bypass":"","secret":"private"}),
            json!({"mode":"invalid","url":"private","bypass":""}),
        ] {
            let reply = call("proxy.startup", params);
            assert_eq!(reply["error"]["code"], -32602);
            assert!(!reply.to_string().contains("private"));
        }
    }

    #[test]
    fn proxy_comparison_only_accepts_four_anonymous_observations() {
        let result = call("proxy.compare", json!({"routes":[0,1,1,1]}));
        assert_eq!(
            result["result"],
            json!({"status":"different","groups":[[0],[1,2,3]],"missing":[]})
        );
        for params in [
            json!({"routes":[0,0,0]}),
            json!({"routes":[0,0,0,0,0]}),
            json!({"routes":[0,null,1,0]}),
            json!({"routes":["private",null,0,0]}),
            json!({"routes":[0,0,0,0],"origin":"private"}),
        ] {
            let reply = call("proxy.compare", params);
            assert_eq!(reply["error"]["code"], -32602);
            assert!(!reply.to_string().contains("private"));
        }
    }

    #[test]
    fn device_languages_reject_untrusted_overrides() {
        for params in [
            json!({}),
            json!({"systemLocale":"zh-CN\r\nsecret"}),
            json!({"systemLocale":"a".repeat(129)}),
            json!({"systemLocale":"en","acceptLanguage":"secret"}),
        ] {
            let reply = call("devices.languages", params);
            assert_eq!(reply["error"]["code"], -32602);
            assert!(!reply.to_string().contains("secret"));
        }
        let result = &call("devices.languages", json!({"systemLocale":"zh-Hant"}))["result"];
        assert_eq!(
            result["system"],
            json!({"language":"zh-CN","devTools":"zh","locale":"","acceptLanguage":""})
        );
    }

    #[test]
    fn inventory_orders_lengths_by_area_and_rejects_contents() {
        let measure = |params| call("site_data.inventory", params);
        assert_eq!(
            measure(json!({"local":[[0,0],[2,5],[4,3]],"session":[[1,2]]}))["result"],
            json!({"bytes":34,"local":{"bytes":28,"sizes":[0,14,14],"largestFirst":[1,2,0]},
            "session":{"bytes":6,"sizes":[6],"largestFirst":[0]}})
        );
        for invalid in [
            json!({"local":[["private",2]],"session":[]}),
            json!({"local":[],"session":[],"origin":"private"}),
            json!({"local":[],"session":[[1,-1]]}),
            json!({"local":vec![[0,1];4097],"session":[]}),
        ] {
            let error = measure(invalid);
            assert_eq!(error["error"]["code"], -32602);
            assert!(!error.to_string().contains("private"));
        }
    }

    #[test]
    fn refresh_checks_both_snapshot_indexes_and_never_returns_contents() {
        let measure = |local: Value| {
            call(
                "site_data.inventory",
                json!({
                    "local":[[2,3],[1,1]],"session":[],
                    "comparison":{"local":local,"session":{"previousCount":1, "links":[], "complete":true}}
                }),
            )
        };
        let previous = json!({"previousCount":2, "links":[null,[0,true]], "complete":true});
        let reply = measure(previous.clone());
        assert_eq!(
            reply["result"]["local"]["changes"],
            json!({
                "current":[1,null],"added":[0],"modified":[1],"removed":[1],"complete":true
            })
        );
        assert_eq!(reply["result"]["session"]["changes"]["removed"], json!([0]));
        for (key, value) in [
            ("links", json!([null])),
            ("links", json!([[0, true], [0, false]])),
            ("links", json!([[2, true], null])),
            ("previousCount", json!(4097)),
            ("key", json!("private-marker")),
        ] {
            let mut invalid = previous.clone();
            invalid[key] = value;
            let reply = measure(invalid);
            assert_eq!(reply["error"]["code"], -32602);
            assert!(!reply.to_string().contains("private-marker"));
        }
    }

    #[test]
    fn site_data_requires_an_explicit_scope_and_never_accepts_page_data() {
        for params in [
            json!({}),
            json!({"scope":"all","kinds":[]}),
            json!({"scope":"origin","kinds":[]}),
            json!({"scope":"origin","kinds":["webStorage","webStorage"]}),
            json!({"scope":"origin","kinds":["cookies"]}),
            json!({"scope":"origin","kinds":["cacheStorage"],"origin":"secret-marker"}),
        ] {
            let reply = call("site_data.plan", params);
            assert_eq!(reply["error"]["code"], -32602);
            assert!(!reply.to_string().contains("secret-marker"));
        }
        for (scope, partition) in [("cache", false), ("all", true)] {
            assert_eq!(
                call("site_data.plan", json!({"scope":scope}))["result"],
                json!({"caches":true,"partition":partition,"dataTypes":[],"cacheStorage":false})
            );
        }
    }

    #[test]
    fn scan_rejects_paths_and_unknown_formats_without_echoing_input() {
        for params in [
            json!({"path":"secret-marker"}),
            json!({"width":8,"height":8,"pixels":"secret-marker","kinds":["other"]}),
            json!({"width":8,"height":8,"pixels":"secret-marker","kinds":["barCode"]}),
        ] {
            let response = call("scan.decode", params);
            assert_eq!(response["error"]["code"], -32602);
            assert!(!response.to_string().contains("secret-marker"));
        }
    }

    #[test]
    fn permission_policy_accepts_no_site_or_runtime_data() {
        let reply = call("permissions.policy", json!({}));
        assert_eq!(
            reply["result"]["automatic"],
            json!(["clipboard-sanitized-write"])
        );
        assert_eq!(reply["result"]["plans"]["allow,ask"], json!([1]));
        for params in [
            json!({"origin":"invalid"}),
            json!({"state":"allow"}),
            json!([]),
        ] {
            assert_eq!(call("permissions.policy", params)["error"]["code"], -32602);
        }
    }

    #[test]
    fn updates_are_opt_in_and_the_policy_accepts_no_coordinates() {
        assert_eq!(
            call("location.updates", json!({}))["result"]["paused"]["show"],
            "publish"
        );
        assert_eq!(
            call("location.updates", json!({"latitude":1}))["error"]["code"],
            -32602
        );
        assert_eq!(
            call("settings.normalize", json!({"settings":{}}))["result"]["simulateLocationUpdates"],
            false
        );
        let saved = call(
            "settings.normalize",
            json!({"settings":{"simulateLocationUpdates":true}}),
        );
        assert_eq!(saved["result"]["simulateLocationUpdates"], true);
        assert_eq!(saved["result"]["syncBrowserLocation"], false);
    }

    #[test]
    fn tenant_plan_only_accepts_local_ordinals() {
        let reply = call(
            "passport.tenant_plan",
            json!({"rows":[[1,1,0],[2,2,1],[1,1,2]]}),
        );
        assert_eq!(
            reply["result"],
            json!([{"row":0,"credential":2},{"row":1,"credential":1}])
        );
        for invalid in [
            json!({"rows":[["private",1,0]]}),
            json!({"rows":[],"account":"private"}),
            json!({"rows":[[0,1,0]]}),
            json!({"rows":[[1,2,3]]}),
            json!({"rows":[[1,1,1,1]]}),
            json!({"rows":vec![[1,1,1];4097]}),
        ] {
            let error = call("passport.tenant_plan", invalid);
            assert_eq!(error["error"]["code"], -32602);
            assert!(!error.to_string().contains("private"));
        }
    }

    #[test]
    fn login_routes_are_fixed_and_do_not_take_page_or_account_input() {
        let routes = &call("passport.login_routes", json!({}))["result"];
        assert_eq!(routes["lark"]["zh-CN"], "https://passport.larksuite.com/accounts/page/login?app_id=7&redirect_uri=https%3A%2F%2Fopen.larksuite.com%2Fminiprogram%2Fapi%2Fv4%2Fopdev_ide%2Fpages%2Fsuccess.html%3Flang%3Den-US&lang=zh-CN");
        assert_eq!(routes["feishu"]["en-US"], "https://passport.feishu.cn/accounts/page/login?app_id=7&redirect_uri=https%3A%2F%2Fopen.feishu.cn%2Fminiprogram%2Fapi%2Fv4%2Fopdev_ide%2Fpages%2Fsuccess.html%3Flang%3Dzh-CN&lang=en-US");
        for params in [
            json!({"url":"private"}),
            json!({"cookie":"private"}),
            json!(["private"]),
        ] {
            let reply = call("passport.login_routes", params);
            assert_eq!(reply["error"]["code"], -32602);
            assert!(!reply.to_string().contains("private"));
        }
    }

    #[test]
    fn preview_qr_is_strict_and_never_echoes_private_inputs() {
        let prefix = "lark://client/web?isDev=1&url=https%3A%2F%2Fexample.org%2F";
        let schema = format!("{prefix}{}", "x".repeat(1400));
        let reply = call("preview.qr", json!({"schema":schema}));
        assert!(reply["result"]["modules"].is_string());
        assert!(reply["result"]["size"].as_u64().unwrap() > 100);
        for params in [
            json!({"schema":"private-marker"}),
            json!({"schema":schema,"url":"private-marker"}),
            json!({"schema":format!("{prefix}private-marker{}", "x".repeat(2400))}),
        ] {
            let response = call("preview.qr", params);
            assert_eq!(response["error"]["code"], -32602);
            assert!(!response.to_string().contains("private-marker"));
        }
    }

    #[test]
    fn location_policy_rejects_coordinates_and_settings_preserve_opt_in() {
        let result = &call("location.policy", json!({}))["result"];
        assert_eq!(result["point"]["disable"], "releasing");
        assert_eq!(
            call("location.policy", json!({"latitude":1}))["error"]["code"],
            -32602
        );
        for accuracy in [0.0, 8.5, -1.0] {
            let location = json!({"latitude":0.0,"longitude":-180.0,"accuracy":accuracy});
            let reply = call(
                "settings.normalize",
                json!({"settings":{"syncBrowserLocation":true,"mockLocation":location}}),
            );
            if accuracy < 0.0 {
                assert_eq!(reply["error"]["code"], -32602);
            } else {
                assert_eq!(reply["result"]["syncBrowserLocation"], true);
                assert_eq!(reply["result"]["mockLocation"], location);
            }
        }
    }

    #[test]
    fn backlight_is_readable_monotone_and_accepts_no_device_or_page_data() {
        let value = call("devices.backlight", json!({}));
        let profile = &value["result"];
        let gains = profile["gains"].as_array().unwrap();
        assert_eq!(gains.len(), 101);
        assert_eq!(gains[0], 152);
        assert_eq!(gains[100], 1000);
        assert!(gains
            .windows(2)
            .all(|w| w[0].as_u64().unwrap() < w[1].as_u64().unwrap()));
        assert_eq!(profile["retainOnNavigation"], json!(["ios"]));
        for params in [
            json!({"value":1}),
            json!({"keepScreenOn":true}),
            json!([]),
            Value::Null,
        ] {
            assert_eq!(call("devices.backlight", params)["error"]["code"], -32602);
        }
    }

    #[test]
    fn accelerometer_only_accepts_empty_startup_requests() {
        let response = call("devices.accelerometer", json!({}));
        assert_eq!(response["result"]["tilt"][10], json!([866, -500]));
        assert_eq!(response["result"]["shake"][0], 1800);
        for params in [
            json!({"enable":true}),
            json!({"x":2}),
            json!([]),
            Value::Null,
        ] {
            assert_eq!(
                call("devices.accelerometer", params)["error"]["code"],
                -32602
            );
        }
    }

    #[test]
    fn compass_cycles_wrap_and_never_accept_sensor_or_page_input() {
        let response = call("devices.compass", json!({}));
        let table = &response["result"];
        assert_eq!(table["intervalMs"], 200);
        let turn = table["turn"].as_array().unwrap();
        let sweep = table["sweep"].as_array().unwrap();
        assert_eq!(turn.len(), 60);
        assert_eq!(sweep.len(), 40);
        for (i, sample) in turn.iter().enumerate() {
            assert_eq!(*sample, i * 60);
        }
        for i in 0..20 {
            assert_eq!(sweep[i].as_i64().unwrap(), -sweep[i + 20].as_i64().unwrap());
        }
        assert_eq!(sweep[10], 450);
        assert_eq!(sweep[30], -450);
        assert_eq!(
            call("devices.compass", json!({"direction":12}))["error"]["code"],
            -32602
        );
    }

    #[test]
    fn custom_network_limits_validate_rates_and_reject_all_other_inputs() {
        let valid = json!({"profile":"normal","downloadKbps":0,"uploadKbps":96,"latencyMs":80});
        let result = call("network.custom", valid.clone());
        assert_eq!(
            result["result"],
            json!({"offline":false,"connectionType":"wifi","downloadThroughput":-1,"uploadThroughput":12000,"latency":80})
        );
        let max = json!({"profile":"4g","downloadKbps":1000000,"uploadKbps":1,"latencyMs":60000});
        assert_eq!(
            call("network.custom", max)["result"]["downloadThroughput"],
            125000000
        );
        for (key, value) in [
            ("profile", json!("offline")),
            ("profile", json!("unknown")),
            ("uploadKbps", json!(-1)),
            ("downloadKbps", json!(1000001)),
            ("latencyMs", json!(60001)),
            ("downloadKbps", json!(0.5)),
            ("uploadKbps", json!("96")),
            ("latencyMs", json!(null)),
            ("urlPattern", json!("*")),
        ] {
            let mut input = valid.clone();
            input[key] = value;
            assert_eq!(call("network.custom", input)["error"]["code"], -32602);
        }
        for input in [
            json!({}),
            json!({"profile":"normal","downloadKbps":0,"uploadKbps":0,"latencyMs":0}),
        ] {
            assert_eq!(call("network.custom", input)["error"]["code"], -32602);
        }
    }

    #[test]
    fn network_profiles_use_bytes_and_never_accept_page_input() {
        let presets = call("network.limit_presets", json!({}));
        assert_eq!(
            presets["result"]["3g"],
            json!({"downloadKbps":400,"uploadKbps":200,"latencyMs":400})
        );
        assert_eq!(
            call("network.limit_presets", json!({"url":"unused"}))["error"]["code"],
            -32602
        );
        let reply = call("network.profiles", json!({}));
        let profiles = &reply["result"];
        assert_eq!(profiles.as_object().unwrap().len(), 4);
        assert_eq!(profiles["normal"]["downloadThroughput"], -1);
        assert!(profiles["normal"].get("connectionType").is_none());
        assert_eq!(profiles["offline"]["offline"], true);
        assert_eq!(profiles["4g"]["uploadThroughput"], 250000);
        assert_eq!(profiles["3g"]["downloadThroughput"], 50000);
        assert_eq!(profiles["3g"]["latency"], 400);
        assert_eq!(
            call("network.profiles", json!({"url":"invalid"}))["error"]["code"],
            -32602
        );
    }

    #[test]
    fn network_origins_accept_only_relative_anonymous_samples() {
        let mut request = json!({"groups":[[
            {"state":"failed","durationMs":45,"offsetMs":3},
            {"state":"complete","durationMs":60,"offsetMs":13}
        ]]});
        assert_eq!(
            call("network.origins", request.clone())["result"],
            json!([{"failed":1,"firstFailure":0,"pending":0,"longest":1,"busyMs":70}])
        );
        request["groups"][0][0]["origin"] = json!("private");
        assert_eq!(call("network.origins", request)["error"]["code"], -32602);
    }

    #[test]
    fn network_comparison_accepts_only_anonymous_samples() {
        let mut request = json!({"groups":[{"before":[{"state":"complete","durationMs":12,"cached":false}],"after":[{"state":"complete","durationMs":23,"cached":false}]}]});
        assert_eq!(
            call("network.compare", request.clone())["result"][0]["deltaMs"],
            11
        );
        request["groups"][0]["before"][0]["url"] = json!("private");
        assert_eq!(call("network.compare", request)["error"]["code"], -32602);
    }

    #[test]
    fn network_separates_simulated_and_system_disconnects() {
        let row = json!({"startMs":0,"endMs":1,"cached":false,"redirect":false,"error":"ERR_INTERNET_DISCONNECTED"});
        let mut offline = row.clone();
        offline["simulatedOffline"] = json!(true);
        let result = call(
            "network.analyze",
            json!({"nowMs":2,"observations":[row,offline]}),
        );
        assert_eq!(result["result"]["rows"][0]["issue"], "offline");
        assert_eq!(result["result"]["rows"][1]["issue"], "simulatedOffline");
    }

    #[test]
    fn network_chains_use_only_valid_snapshot_indices() {
        let analyze = |from| {
            call(
                "network.analyze",
                json!({"nowMs":8,"observations":[
                    {"startMs":1,"endMs":2,"status":302,"redirect":true,"cached":false},
                    {"startMs":5,"endMs":8,"error":"ERR_TOO_MANY_REDIRECTS","redirect":false,"cached":false,"redirectFrom":from}
                ]}),
            )
        };
        let result = analyze(json!(0));
        assert_eq!(
            result["result"]["chains"],
            json!([{"members":[0,1],"spanMs":7}])
        );
        assert_eq!(result["result"]["rows"][1]["issue"], "redirectLimit");
        for invalid in [json!(-1), json!(1), json!("private")] {
            assert_eq!(analyze(invalid)["error"]["code"], -32602);
        }
    }

    #[test]
    fn network_snapshot_rejects_urls_and_oversized_batches() {
        let call = |params| {
            response(
                &handle_line(&request(1, "network.analyze", params))
                    .unwrap()
                    .unwrap(),
            )
        };
        let row = json!({"startMs":1,"endMs":3, "status":404,"redirect":false,"cached":false});
        assert_eq!(
            call(json!({"nowMs":3,"observations":[row]}))["result"]["rows"][0]["issue"],
            "missing"
        );
        let mut extra = row.clone();
        extra["url"] = json!("private");
        for params in [
            json!({"nowMs":3,"observations":[extra]}),
            json!({"nowMs":3,"observations":vec![row;301]}),
        ] {
            let reply = call(params);
            assert_eq!(reply["error"]["code"], -32602);
            assert!(!reply.to_string().contains("private"));
        }
    }

    #[test]
    fn login_history_filters_legacy_urls_and_does_not_repeat_identity_actions() {
        let ordinary = "https://dev.test/?code=sku&x=a+b#route";
        let account = "https://dev.test/#mode=account";
        let raw = json!({"urlHistory":[
            "opdev://open?url=https%3A%2F%2Fdev.test%2F%3Fcode%3Dprivate%26state%3Dx",
            "https://dev.test/#/detail?access_token=private", ordinary],
            "lastUrl":"https://dev.test/?auth_code=private"});
        let clean = call("settings.normalize", json!({"settings":raw}));
        assert_eq!(clean["result"]["urlHistory"], json!([ordinary]));
        assert_eq!(clean["result"]["lastUrl"], "");
        let rejected = call(
            "settings.push_history",
            json!({"settings":raw,"url":"https://dev.test/#access_token=private"}),
        );
        assert_eq!(rejected["error"]["code"], -32602);
        assert!(!rejected.to_string().contains("private"));
        let pushed = call(
            "settings.push_history",
            json!({"settings":raw,"url":account}),
        );
        assert_eq!(pushed["result"]["urlHistory"], json!([account, ordinary]));
        assert_eq!(pushed["result"]["lastUrl"], "");
    }

    #[test]
    fn history_normalization_and_push_share_canonical_identity() {
        let raw = json!({"urlHistory":[null,{}, "https://dev.test", "https://DEV.TEST:443/", "https://dev.test/#tab", "https://user:private@dev.test"]});
        let cleaned = call("settings.normalize", json!({"settings":raw}));
        assert_eq!(
            cleaned["result"]["urlHistory"],
            json!(["https://dev.test", "https://dev.test/#tab"])
        );
        let input = "https://dev.test:443/dir/..";
        let updated = call("settings.push_history", json!({"settings":raw,"url":input}));
        assert_eq!(
            updated["result"]["urlHistory"],
            json!([input, "https://dev.test/#tab"])
        );
        assert_eq!(updated["result"]["lastUrl"], input);
        for url in ["", "https://guest:private@dev.test/"] {
            let reply = call("settings.push_history", json!({"settings":raw,"url":url}));
            assert_eq!(reply["error"]["code"], -32602);
            assert!(!reply.to_string().contains("private"));
        }
    }

    #[test]
    fn console_analyze_checks_document_boundaries_and_legacy_shape() {
        let old = json!({"key":0,"level":"error","current":false});
        let second = json!({"key":1,"level":"error","current":false});
        let current = json!({"key":1,"level":"error","current":true});
        let legacy = call("console.analyze", json!({"rows":[old,current]}));
        assert!(legacy["result"].get("loads").is_none());
        let analyze = |starts, rows| call("console.analyze", json!({"starts":starts,"rows":rows}));
        assert_eq!(analyze(json!([]), json!([]))["result"]["loads"], json!([]));
        for starts in [
            json!([]),
            json!([1]),
            json!([0, 0]),
            json!([0, 2]),
            json!([0, 9]),
            json!([0, 1, 0]),
        ] {
            assert_eq!(
                analyze(starts, json!([old, second]))["error"]["code"],
                -32602
            );
        }
        for (starts, rows) in [
            (json!([0]), json!([old, current])),
            (json!([0, 1]), json!([old, old])),
            (
                json!([0, 1]),
                json!([{"key":0,"level":"error","current":true},second]),
            ),
        ] {
            assert_eq!(analyze(starts, rows)["error"]["code"], -32602);
        }
    }

    #[test]
    fn console_analyze_validates_limits_and_rejects_message_text() {
        let analyze = |rows| call("console.analyze", json!({"rows":rows}));
        let row = json!({"key":0,"level":"warning","current":true});
        let full = analyze(vec![row.clone(); 500]);
        assert_eq!(full["result"]["groups"][0]["count"], 500);
        assert_eq!(
            full["result"]["groups"][0]["members"],
            json!((0..500).collect::<Vec<_>>())
        );
        assert_eq!(analyze(vec![row.clone(); 501])["error"]["code"], -32602);
        for other in [
            json!({"key":0,"level":"info","current":true}),
            json!({"key":0,"level":"warning","current":false}),
            json!({"key":2,"level":"warning","current":true}),
            json!({"key":1,"level":"warning","current":true,"message":"secret-text"}),
            json!({"key":1,"level":"warning","current":true,"source":"secret-text"}),
        ] {
            let reply = analyze(vec![row.clone(), other]);
            assert_eq!(reply["error"]["code"], -32602);
            assert!(!reply.to_string().contains("secret-text"));
        }
    }

    #[test]
    fn workspace_only_accepts_matching_sizes_and_a_dock_rectangle() {
        let call = |params| {
            response(
                &handle_line(&request(1, "capture.workspace", params))
                    .unwrap()
                    .unwrap(),
            )
        };
        let mut frame = json!({
            "content":{"width":800,"height":600},
            "surface":{"width":1600,"height":1200},
            "bounds":{"x":300,"y":80,"width":500,"height":520},
            "panel":{"width":1000,"height":1040}
        });
        assert_eq!(
            call(frame.clone())["result"],
            json!({"x":600,"y":160,"width":1000,"height":1040})
        );
        for field in ["content", "surface", "bounds", "panel"] {
            let mut extra = frame.clone();
            extra[field]["url"] = json!("unexpected");
            assert_eq!(call(extra)["error"]["code"], -32602);
        }
        frame["pixels"] = json!([]);
        assert_eq!(call(frame)["error"]["code"], -32602);
    }

    #[test]
    fn capture_accepts_geometry_only() {
        let call = |params| {
            response(
                &handle_line(&request(1, "capture.plan", params))
                    .unwrap()
                    .unwrap(),
            )
        };
        let size = json!({"width": 390, "height":753});
        assert_eq!(
            call(json!({"mode":"viewport","size":size}))["result"],
            json!({"density":1,"tiles":[{"x":0,"y":0,"width":390,"height":753}]})
        );
        for params in [
            json!({"mode":"full","size":size}),
            json!({"mode":"viewport","size":size,"url":"unexpected"}),
            json!({"mode":"viewport","size":{"width":1,"height":1,"data":"unexpected"}}),
        ] {
            assert_eq!(call(params)["error"]["code"], -32602);
        }
    }

    #[test]
    fn jsapi_mock_batch_only_accepts_consistent_pairs() {
        for params in [
            json!({"saved":[],"draft":[[1,1]],"sample":"private"}),
            json!({"saved":[],"draft":[[1,1,2]]}),
            json!({"saved":[],"draft":[[1,0]]}),
            json!({"saved":[[2,1]],"draft":[[1,1]]}),
            json!({"saved":[],"draft":[{"apiName":"scanCode"}]}),
        ] {
            let value = response(
                &handle_line(&request(1, "jsapi.mock_batch", params))
                    .unwrap()
                    .unwrap(),
            );
            assert_eq!(value["error"]["code"], -32602);
        }
    }

    #[test]
    fn jsapi_mock_edit_never_takes_response_data_or_samples() {
        let call = |params| {
            response(
                &handle_line(&request(1, "jsapi.mock_edit", params))
                    .unwrap()
                    .unwrap(),
            )
        };
        let draft = json!({"apiName":"getNetworkType","enable":true,"filtered":true});
        assert_eq!(
            call(json!({"rules":[],"index":null,"draft":draft}))["result"],
            json!({"index":0,"blockedBy":null,"hides":[]})
        );
        for params in [
            json!({"rules":[],"index":0,"draft":draft}),
            json!({"rules":[],"draft":draft,"sample":"private-input"}),
            json!({"rules":[],"draft":{"apiName":"config","enable":true,"filtered":true}}),
            json!({"rules":[],"draft":{"apiName":"x","enable":true,"filtered":true,"response":"private-input"}}),
        ] {
            let error = call(params);
            assert_eq!(error["error"]["code"], -32602);
            assert!(!error.to_string().contains("private-input"));
        }
    }

    #[test]
    fn jsapi_mock_plan_accepts_headers_only() {
        let call = |params| {
            response(
                &handle_line(&request(1, "jsapi.mock_plan", params))
                    .unwrap()
                    .unwrap(),
            )
        };
        let rule = json!({"apiName":"getNetworkType","enable":true,"filtered":false});
        assert_eq!(
            call(json!({"rules":[rule,rule]}))["result"],
            json!([{"kind":"candidate"},{"kind":"shadowed","by":0}])
        );
        for params in [
            json!({"rules":[rule],"url":"private"}),
            json!({"rules":[{"apiName":"x","enable":true,"filtered":false,"response":"private"}]}),
            json!({"rules":[{"apiName":"private","enable":true}]}),
            json!({}),
            json!([[]]),
        ] {
            let reply = call(params);
            assert_eq!(reply["error"]["code"], -32602);
            assert!(!reply.to_string().contains("private"));
        }
    }

    #[test]
    fn recovery_probe_accepts_no_business_data() {
        let ping = |params| {
            response(
                &handle_line(&request(9, "system.ping", params))
                    .unwrap()
                    .unwrap(),
            )
        };
        assert_eq!(
            ping(json!({})),
            json!({"jsonrpc":"2.0","id":9,"result":"pong"})
        );
        let bad = ping(json!({"url":"private-address"}));
        assert_eq!(bad["error"]["code"], -32602);
        assert!(!bad.to_string().contains("private-address"));
    }

    #[test]
    fn feedback_rules_do_not_take_dialog_content() {
        let call = |params| {
            response(
                &handle_line(&request(1, "jsapi.feedback", params))
                    .unwrap()
                    .unwrap(),
            )
        };
        let reply = call(json!({}));
        assert_eq!(reply["result"]["promptButtonUnits"], 8);
        assert_eq!(reply["result"]["navigation"]["ios"]["right"], json!([1, 0]));
        let buttons = call(json!({"right":{"items":[{"id":"private-id"}]}}));
        assert_eq!(buttons["error"]["code"], -32602);
        assert!(!buttons.to_string().contains("private-id"));
        assert_eq!(reply["result"]["loadingMs"], 86_400_000);
        let invalid = call(json!({"title":"private-feedback"}));
        assert_eq!(invalid["error"]["code"], -32602);
        assert!(!invalid.to_string().contains("private-feedback"));
    }

    #[test]
    fn connectivity_matches_traffic_and_accepts_no_guest_input() {
        let call =
            |method, params| response(&handle_line(&request(1, method, params)).unwrap().unwrap());
        let states = call("network.connectivity", json!({}))["result"].clone();
        let traffic = call("network.profiles", json!({}))["result"].clone();
        assert_eq!(states.as_object().unwrap().len(), 4);
        for (profile, network, wifi) in [
            ("normal", "wifi", "connected"),
            ("3g", "3g", "disconnected"),
            ("4g", "4g", "disconnected"),
            ("offline", "none", "off"),
        ] {
            let online = !traffic[profile]["offline"].as_bool().unwrap();
            assert_eq!(
                states[profile],
                json!({
                    "networkType": network, "pcType": if online { "connected" } else { "none" },
                    "isConnected": online, "wifi": wifi
                })
            );
        }
        let invalid = call("network.connectivity", json!({"ssid":"private-network"}));
        assert_eq!(invalid["error"]["code"], -32602);
        assert!(!invalid.to_string().contains("private-network"));
    }

    #[test]
    fn inspector_placement_accepts_only_valid_bounds() {
        let area = json!({"x":-1700,"y":0,"width":1300,"height":900});
        let previous = json!({"x":-1390,"y":113,"width":730,"height":590});
        let reply = call(
            "window.devtools_bounds",
            json!({"area":area,"previous":previous}),
        );
        assert_eq!(
            reply["result"],
            json!({"x":-1390,"y":113,"width":730,"height":590,"minWidth":460,"minHeight":320})
        );
        for params in [
            json!({}),
            json!({"area":area,"extra":3}),
            json!({"area":area,"previous":{"x":5}}),
            json!({"area":area,"previous":{"x":5,"y":0,"width":-20,"height":42}}),
        ] {
            assert_eq!(
                call("window.devtools_bounds", params)["error"]["code"],
                -32602
            );
        }
    }

    #[test]
    fn fit_steps_are_read_only_and_independent_of_the_saved_zoom() {
        let reply = call("window.fit_steps", json!({}));
        assert_eq!(reply["result"]["1366"][29], json!([410, 442]));
        let invalid = call("window.fit_steps", json!({"width": 410}));
        assert_eq!(invalid["error"]["code"], -32602);
        let settings = call(
            "settings.normalize",
            json!({"settings":{"zoom":75,"autoFit":true}}),
        );
        assert_eq!(settings["result"]["autoFit"], true);
        assert_eq!(settings["result"]["zoom"], 75);
        let old = call("settings.normalize", json!({"settings":{"zoom":90}}));
        assert_eq!(old["result"]["autoFit"], false);
    }

    #[test]
    fn catalog_accepts_no_guest_input() {
        let reply = call("jsapi.catalog", json!({}));
        assert_eq!(reply["result"].as_array().unwrap().len(), 117);
        for params in [
            json!({"query":"name"}),
            json!({"rules":[]}),
            json!({"params":{}}),
            json!([]),
        ] {
            assert_eq!(call("jsapi.catalog", params)["error"]["code"], -32602);
        }
    }

    #[test]
    fn jsapi_routes_match_individual_classification_and_reject_guest_input() {
        let call =
            |method, params| response(&handle_line(&request(1, method, params)).unwrap().unwrap());
        let routes = &call("jsapi.routes", json!({}))["result"];
        assert_eq!(
            routes["realAuth"],
            json!(["config", "requestAuthCode", "requestAccess"])
        );
        assert_eq!(routes.as_object().unwrap().len(), 11);
        assert_eq!(
            routes["backlight"],
            json!([
                "getScreenBrightness",
                "setScreenBrightness",
                "setKeepScreenOn"
            ])
        );
        for (key, methods) in [
            (
                "network",
                &[
                    "getNetworkType",
                    "device.connection.getNetworkType",
                    "getConnectedWifi",
                    "device.connection.getConnectedWifi",
                    "getWifiStatus",
                ][..],
            ),
            ("scan", &["scanCode", "biz.util.scan"]),
            ("webPreview", &["openSchema"]),
            (
                "orientation",
                &[
                    "device.screen.lockViewOrientation",
                    "device.screen.unlockViewOrientation",
                ],
            ),
            (
                "locationUpdates",
                &["startLocationUpdate", "stopLocationUpdate"],
            ),
            ("compass", &["startCompass", "stopCompass"]),
            (
                "accelerometer",
                &["startAccelerometer", "stopAccelerometer"],
            ),
        ] {
            assert_eq!(routes[key], json!(methods));
            for method in methods {
                let reply = call("jsapi.classify", json!({"method": method}));
                assert_eq!(reply["result"]["kind"], "mock");
                assert_eq!(reply["result"]["requiresRealAuth"], false);
            }
        }
        for (kind, count) in [("main", 35), ("shell", 34)] {
            let names = routes[kind].as_array().unwrap();
            assert_eq!(names.len(), count);
            for name in names {
                let reply = call("jsapi.classify", json!({"method": name}));
                assert_eq!(reply["result"]["kind"], kind);
                assert_eq!(
                    reply["result"]["requiresRealAuth"],
                    routes["realAuth"].as_array().unwrap().contains(name)
                );
            }
        }
        for params in [json!({"method": "unexpected"}), json!([]), Value::Null] {
            let reply = call("jsapi.routes", params);
            assert_eq!(reply["error"]["code"], -32602);
            assert!(!reply.to_string().contains("unexpected"));
        }
    }

    #[test]
    fn navigation_aliases_are_disjoint_shell_routes_and_opt_in_only() {
        let mut routes = call("jsapi.routes", json!({"navigation":true}))["result"].clone();
        let mut seen = std::collections::HashSet::new();
        for (key, expected) in [
            ("pageBack", json!(["navigateBack", "biz.navigation.goBack"])),
            (
                "pageClose",
                json!(["closeWindow", "navigateClose", "biz.navigation.close"]),
            ),
            ("pageOpen", json!(["biz.util.openLink"])),
        ] {
            assert_eq!(
                routes.as_object_mut().unwrap().remove(key),
                Some(expected.clone())
            );
            for method in expected.as_array().unwrap() {
                assert!(routes["shell"].as_array().unwrap().contains(method));
                assert!(seen.insert(method.clone()));
            }
        }
        assert_eq!(routes, call("jsapi.routes", json!({}))["result"]);
        for bad in [
            json!({"navigation":"true"}),
            json!({"navigation":true,"url":"unexpected"}),
        ] {
            assert_eq!(call("jsapi.routes", bad)["error"]["code"], -32602);
        }
    }

    #[test]
    fn preview_size_ignores_mobile_options_and_only_accepts_dimensions() {
        let preview = |extra: Value| {
            let mut input = json!({
                "platform": "pc", "defaultSize":{"width":980,"height":720},
                "workArea":{"width":1440,"height":900}
            });
            input
                .as_object_mut()
                .unwrap()
                .extend(extra.as_object().unwrap().clone());
            call("jsapi.preview_size", input)
        };
        assert_eq!(
            preview(json!({}))["result"],
            json!({"width":980,"height":720})
        );
        assert_eq!(
            preview(json!({"width": 1, "height": 9999}))["result"],
            json!({"width":640,"height":900})
        );
        assert_eq!(
            preview(json!({"width":9999,"height": 5}))["result"],
            json!({"width":1440,"height":480})
        );
        assert_eq!(
            preview(json!({"workArea":{"width":320,"height":200}}))["result"],
            json!({"width":320,"height":200})
        );
        for platform in ["ios", "android"] {
            assert_eq!(
                preview(json!({"platform":platform,"width":4, "height":10,
                "defaultSize":{"width":390,"height":844}}))["result"],
                json!({"width":390,"height":844})
            );
        }
        for extra in [
            json!({"width":0}),
            json!({"height":1.1}),
            json!({"width":-1}),
            json!({"schema":"private"}),
            json!({"defaultSize":{"width":390,"height":844,"url":"private"}}),
        ] {
            let reply = preview(extra);
            assert_eq!(reply["error"]["code"], -32602);
            assert!(!reply.to_string().contains("private"));
        }
    }

    #[test]
    fn page_exit_respects_false_overrides_and_rejects_private_fields() {
        let plan = |extra: Value| {
            let mut opts = json!({
                "platform":"ios", "trigger":"back", "canGoBack":true,
                "tag":null,"page":null,"view":true,"confirmBack":true,"confirmClose":false
            });
            opts.as_object_mut()
                .unwrap()
                .extend(extra.as_object().unwrap().clone());
            response(
                &handle_line(&request(1, "jsapi.exit_plan", opts))
                    .unwrap()
                    .unwrap(),
            )
        };
        assert_eq!(
            plan(json!({}))["result"],
            json!({"action":"close","confirm":true})
        );
        assert_eq!(plan(json!({"page":false}))["result"]["action"], "back");
        assert_eq!(
            plan(json!({"tag":false,"page":true}))["result"]["action"],
            "back"
        );
        assert_eq!(plan(json!({"trigger":"swipe"}))["result"]["confirm"], false);
        assert_eq!(
            plan(json!({"platform":"android","trigger":"swipe"}))["result"]["confirm"],
            true
        );
        assert_eq!(
            plan(json!({"platform":"pc","trigger":"swipe"}))["result"]["action"],
            "ignore"
        );
        assert_eq!(plan(json!({"platform":"pc"}))["result"]["action"], "back");
        assert_eq!(
            plan(json!({"trigger":"close"}))["result"],
            json!({"action":"close","confirm":false})
        );
        for extra in [
            json!({"url":"private"}),
            json!({"tag":"private"}),
            json!({"trigger":"private"}),
        ] {
            let reply = plan(extra);
            assert_eq!(reply["error"]["code"], -32602);
            assert!(!reply.to_string().contains("private"));
        }
    }

    #[test]
    fn custom_devices_inherit_the_bridge_without_disclosing_a_label_in_ua() {
        let row = json!({"id":"custom-0123456789abcdef0123456789abcdef","name":"测试 iPhone","baseId":"nexus-5x","width":421,"height":893,"dpr":2.625});
        let profiles = call("devices.custom", json!({"devices":[row]}));
        let profile = &profiles["result"][0];
        assert_eq!(profile["device"]["name"], row["name"]);
        assert_eq!(profile["device"]["dpr"], 2.625);
        assert_eq!(profile["viewport"], json!({"width":421,"height":829}));
        let ua = profile["userAgents"]["en-US"].as_str().unwrap();
        assert!(ua.contains("Android") && !ua.contains("iPhone"));
        assert_eq!(
            call(
                "devices.custom_fit",
                json!({"device":row,"width":410,"height":530})
            )["result"],
            50
        );
        for (key, bad) in [
            ("id", json!("iphone-13")),
            ("baseId", json!("pc-mac")),
            ("name", json!("x\ny")),
            ("width", json!(1234)),
            ("height", json!(123)),
            ("dpr", json!(0)),
            ("ua", json!("iPhone")),
        ] {
            let mut invalid = row.clone();
            invalid[key] = bad;
            assert_eq!(
                call("devices.custom", json!({"devices":[invalid]}))["error"]["code"],
                -32602
            );
            let settings = call(
                "settings.normalize",
                json!({"settings":{"customDevices":[invalid,row,row]}}),
            );
            assert_eq!(settings["result"]["customDevices"], json!([row]));
        }
        assert_eq!(
            call("devices.custom", json!({"devices":[row,row]}))["error"]["code"],
            -32602
        );
    }

    #[test]
    fn fit_zoom_accepts_only_mobile_device_and_canvas_dimensions() {
        let call = |params| {
            response(
                &handle_line(&request(1, "devices.fit_zoom", params))
                    .unwrap()
                    .unwrap(),
            )
        };
        assert_eq!(
            call(json!({"deviceId":"ipad-pro","width":410,"height":530}))["result"],
            38
        );
        for params in [
            json!({"deviceId":"pc-mac","width":410,"height":530}),
            json!({"deviceId":"sensitive","width":410,"height":530}),
            json!({"deviceId":"ipad-pro","width":410,"height":530, "url":"sensitive"}),
            json!({"deviceId":"ipad-pro","width":-1,"height":530}),
            json!({"deviceId":"ipad-pro","width":410.4,"height":530}),
            json!({"deviceId":"ipad-pro","width":410,"height":0}),
            json!(null),
        ] {
            let reply = call(params);
            assert_eq!(reply["error"]["code"], -32602);
            assert!(!reply.to_string().contains("sensitive"));
        }
    }

    #[test]
    fn system_info_does_not_accept_page_or_host_data() {
        let call = |p| {
            response(
                &handle_line(&request(1, "devices.system_info", p))
                    .unwrap()
                    .unwrap(),
            )
        };
        let table = call(json!({}));
        assert_eq!(table["result"]["iphone-13"]["screenWidth"], 390);
        for p in [
            json!({"userAgent":"sensitive"}),
            json!({"deviceId":"sensitive"}),
            json!(null),
        ] {
            let reply = call(p);
            assert_eq!(reply["error"]["code"], -32602);
            assert!(!reply.to_string().contains("sensitive"));
        }
    }

    #[test]
    fn file_planning_rejects_private_payloads() {
        let call = |params| {
            response(
                &handle_line(&request(1, "files.plan", params))
                    .unwrap()
                    .unwrap(),
            )
        };
        let mut params = json!({"operation":"read","platform":"ios","size":4,"position":1,"encoding":"ucs-2","active":0});
        let media = json!({"operation":"media","legacy":false,"platform":"ios","album":true,
            "images":true,"videos":true,"original":false,"compressed":true});
        let video = json!({"operation":"video","width":320,"height":180,"size":1000000,"millis":2000,"compress":true});
        assert_eq!(call(media.clone())["result"]["max"], 9);
        assert_eq!(call(video.clone())["result"]["bitrate"], 172800);
        for mut plan in [media, video] {
            plan["filePath"] = json!("sensitive");
            let reply = call(plan);
            assert_eq!(reply["error"]["code"], -32602);
            assert!(!reply.to_string().contains("sensitive"));
        }
        assert_eq!(
            call(params.clone())["result"],
            json!({"offset":1,"bytes":3,"encoding":"utf16le"})
        );
        for key in ["filePath", "path", "data", "origin"] {
            params[key] = json!("sensitive");
            let reply = call(params.clone());
            assert_eq!(reply["error"]["code"], -32602);
            assert!(!reply.to_string().contains("sensitive"));
            params.as_object_mut().unwrap().remove(key);
        }
    }

    #[test]
    fn device_search_does_not_take_queries() {
        let reply = call("devices.search_index", json!({}));
        assert_eq!(reply["result"].as_array().unwrap().len(), 28);
        assert_eq!(
            reply["result"][0]["models"],
            json!(["iphone13", "iphone13pro", "iphone14"])
        );
        assert_eq!(
            call("devices.search_index", json!({"query":"iphone"}))["error"]["code"],
            -32602
        );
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
    fn shortcuts_are_unambiguous_and_never_accept_keystrokes_or_page_text() {
        let output = handle_line(&request(1, "window.shortcuts", json!({})))
            .unwrap()
            .unwrap();
        let table = &response(&output)["result"];
        for (platform, primary, back) in [
            ("mac", "Meta", "Meta+BracketLeft"),
            ("other", "Control", "Alt+ArrowLeft"),
        ] {
            let rows = &table[platform];
            assert_eq!(rows["back"], json!([back]));
            assert_eq!(rows["find"], json!([format!("{primary}+KeyF")]));
            assert_eq!(
                rows["findPrevious"],
                json!([format!("{primary}+Shift+KeyG"), "Shift+F3"])
            );
            let mut chords = std::collections::BTreeSet::new();
            for list in rows.as_object().unwrap().values() {
                for chord in list.as_array().unwrap() {
                    assert!(chords.insert(chord.as_str().unwrap()));
                }
            }
            assert_eq!(chords.len(), 9);
        }
        for params in [
            json!({"code":"KeyF"}),
            json!({"query":"private"}),
            json!([]),
            Value::Null,
        ] {
            let error = handle_line(&request(1, "window.shortcuts", params))
                .unwrap()
                .unwrap();
            assert_eq!(response(&error)["error"]["code"], -32602);
            assert!(!error.contains("private"));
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
                "width": 1180, "height": 766, "minWidth": 959, "minHeight": 640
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
    fn pc_preview_failure_does_not_infer_logout_or_confirm_delivery() {
        for (status, reason, hint) in [
            (401, "rejected", "account"),
            (403, "rejected", "forbidden"),
            (407, "rejected", "proxy"),
            (408, "unconfirmed", "timeout"),
            (429, "rejected", "rateLimit"),
            (500, "unconfirmed", "server"),
            (599, "unconfirmed", "server"),
        ] {
            assert_eq!(
                call("preview.pc_failure", json!({"issue":status}))["result"],
                json!({"reason":reason,"hint":hint,"httpStatus":status})
            );
        }
        for issue in [
            "offline",
            "dns",
            "proxy",
            "timeout",
            "certificate",
            "connection",
            "blocked",
        ] {
            assert_eq!(
                call("preview.pc_failure", json!({"issue":issue}))["result"],
                json!({"reason":"unconfirmed","hint":issue})
            );
        }
        assert_eq!(
            call("preview.pc_failure", json!({"issue":"proxySetup"}))["result"],
            json!({"reason":"rejected","hint":"proxySetup"})
        );
    }

    #[test]
    fn pc_preview_failure_accepts_no_private_or_arbitrary_input() {
        for invalid in [
            json!({}),
            json!({"issue":399}),
            json!({"issue":600}),
            json!({"issue":401.5}),
            json!({"issue":"401"}),
            json!({"issue":"private-value"}),
            json!({"issue":{"offline":"private-value"}}),
            json!({"issue":{"offline":null}}),
            json!({"issue":401,"url":"private-value"}),
            json!({"issue":"proxy","cookie":"private-value"}),
        ] {
            let reply = call("preview.pc_failure", invalid);
            assert_eq!(reply["error"]["code"], -32602);
            assert!(!reply.to_string().contains("private-value"));
        }
    }

    #[test]
    fn lan_plan_validates_anonymous_prefixes_and_adapter_hints() {
        let rows = json!([
            [43518, false],
            [44048, true],
            [49320, false],
            [32512, false]
        ]);
        assert_eq!(
            call("preview.lan_plan", json!({"rows":rows}))["result"],
            json!([[2, "private"], [1, "virtual"], [0, "linkLocal"]])
        );
        assert_eq!(
            call("preview.lan_plan", json!({"rows":vec![(256,false);256]}))["result"]
                .as_array()
                .unwrap()
                .len(),
            256
        );
        for invalid in [
            json!({"rows":vec![(256,false);257]}),
            json!({"rows":[[65536,false]]}),
            json!({"rows":[[0,1]]}),
            json!({"rows":[[256,false,"private-value"]]}),
            json!({"rows":[],"name":"private-value"}),
        ] {
            let reply = call("preview.lan_plan", invalid);
            assert_eq!(reply["error"]["code"], -32602);
            assert!(!reply.to_string().contains("private-value"));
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
    fn location_round_trip_preserves_both_coordinates() {
        let location = json!({"latitude":31.23043,"longitude":121.47372999999999_f64});
        let line = request(
            1,
            "settings.normalize",
            json!({"settings":{"mockLocation":location}}),
        );
        let normalized = response(&handle_line(&line).unwrap().unwrap());
        assert_eq!(normalized["result"]["mockLocation"], location);
    }

    #[test]
    fn toolbar_normalization_and_plans_share_action_names() {
        let saved = call(
            "settings.normalize",
            json!({"settings":{"toolbar":["preview","jsapi","jsapi","other"]}}),
        );
        assert_eq!(saved["result"]["toolbar"], json!(["jsapi", "preview"]));
        let plan = call(
            "window.toolbar",
            json!({"actions":saved["result"]["toolbar"]}),
        );
        assert_eq!(
            plan["result"]["limited"][0],
            json!(["jsapi", "network", "preview"])
        );
        for params in [
            json!({}),
            json!({"actions":["unknown"]}),
            json!({"actions":[],"url":"unused"}),
        ] {
            assert_eq!(call("window.toolbar", params)["error"]["code"], -32602);
        }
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
    fn matches_mock_rules() {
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
    }

    #[test]
    fn auth_and_rule_sync_cannot_be_mocked() {
        for method in [
            "config",
            "requestAuthCode",
            "requestAccess",
            "$syncMockList",
            "$mockListUpdated",
        ] {
            let rules = json!([{ "apiName": method, "response": { "status": "fail" } }]);
            let output = handle_line(&request(
                4,
                "mock.match",
                json!({ "rules": rules, "method": method, "params": {} }),
            ))
            .unwrap()
            .unwrap();
            assert_eq!(
                response(&output).get("result"),
                Some(&Value::Null),
                "{method}"
            );
        }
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
