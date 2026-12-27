//! Stateless MCP Streamable HTTP listener. This mode has no access to the
//! ordinary JSON-RPC dispatcher (including settings, logs and other services).
mod host;

use axum::{
    body::to_bytes,
    extract::{Request, State},
    http::{header, HeaderMap, Method, StatusCode},
    response::{
        sse::{Event, KeepAlive, Sse},
        IntoResponse, Response,
    },
    Router,
};
use futures_util::{stream, StreamExt};
use host::Host;
use serde::Serialize;
use serde_json::{json, Value};
use std::{convert::Infallible, io, net::Ipv4Addr, sync::Arc, time::Duration};
use tokio::net::TcpListener;

const CATALOG: &str = include_str!("../../../../packages/larto-mcp/src/tools.json");
const VERSIONS: &[&str] = &[
    "2025-11-25",
    "2025-06-18",
    "2025-03-26",
    "2024-11-05",
    "2024-10-07",
];
const MAX_REQUEST: usize = 4 * 1024 * 1024;

#[derive(Serialize)]
struct Health<'a> {
    ok: bool,
    app: &'static str,
    version: &'a str,
    guest: Box<serde_json::value::RawValue>,
}

struct Service {
    version: String,
    catalog: Value,
    host: Host,
}

pub fn run(port: u16, version: String) -> io::Result<()> {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?;
    let result = runtime.block_on(async {
        let catalog = serde_json::from_str(CATALOG)?;
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, port)).await?;
        let port = listener.local_addr()?.port();
        let (host, calls) = Host::channel();
        let service = Arc::new(Service {
            version,
            catalog,
            host,
        });
        let app = Router::new().fallback(handle).with_state(service.clone());
        tokio::select! {
            outcome = axum::serve(listener, app) => outcome,
            outcome = host::run(port, calls, &service.catalog) => outcome,
        }
    });
    // A pending blocking stdin read must not keep a failed listener alive.
    runtime.shutdown_background();
    result
}

fn loopback(host: &str) -> bool {
    ["127.0.0.1", "localhost", "[::1]"].iter().any(|base| {
        host == *base
            || host
                .strip_prefix(base)
                .and_then(|s| s.strip_prefix(':'))
                .is_some_and(|port| {
                    !port.is_empty()
                        && port.bytes().all(|c| c.is_ascii_digit())
                        && port.parse::<u16>().is_ok()
                })
    })
}

fn field<'a>(headers: &'a HeaderMap, key: &str) -> &'a str {
    headers
        .get(key)
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default()
}

fn error(id: Value, code: i32, message: &str) -> Value {
    json!({"jsonrpc":"2.0","id":id,"error":{"code":code,"message":message}})
}

fn json_response(status: StatusCode, value: impl Serialize) -> Response {
    (
        status,
        [(header::CONTENT_TYPE, "application/json")],
        serde_json::to_string(&value).expect("serializable response"),
    )
        .into_response()
}

fn reject(status: StatusCode, code: i32, message: &str) -> Response {
    json_response(status, error(Value::Null, code, message))
}

fn invalid_version(headers: &HeaderMap) -> Option<Response> {
    let version = field(headers, "mcp-protocol-version");
    if !headers.contains_key("mcp-protocol-version")
        || (headers.get_all("mcp-protocol-version").iter().count() == 1
            && VERSIONS.contains(&version))
    {
        return None;
    }
    Some(reject(
        StatusCode::BAD_REQUEST,
        -32000,
        &format!(
            "Bad Request: Unsupported protocol version: {version} (supported versions: {})",
            VERSIONS.join(", ")
        ),
    ))
}

// Match the SDK's strict JSON-RPC envelopes before dispatching *any* part of a
// batch. JavaScript accepts integral exponents, but not unsafe integer IDs.
fn safe_integer(v: &Value) -> bool {
    v.as_f64()
        .is_some_and(|n| n.fract() == 0.0 && n.abs() <= 9_007_199_254_740_991.0)
}

fn valid_id(v: &Value) -> bool {
    v.is_string() || safe_integer(v)
}

fn valid_params(v: &Value) -> bool {
    v.is_object()
        && v.get("_meta").is_none_or(|meta| {
            meta.is_object()
                && meta.get("progressToken").is_none_or(valid_id)
                && meta
                    .get("io.modelcontextprotocol/related-task")
                    .is_none_or(|task| task["taskId"].is_string())
        })
}

fn valid_message(message: &Value) -> bool {
    if message["jsonrpc"] != "2.0" || !message.get("id").is_none_or(valid_id) {
        return false;
    }
    let only = |allowed: &[&str]| {
        message
            .as_object()
            .is_some_and(|map| map.keys().all(|key| allowed.contains(&key.as_str())))
    };
    if message["method"].is_string() {
        return only(&["jsonrpc", "id", "method", "params"])
            && message.get("params").is_none_or(valid_params);
    }
    // Client responses may accompany notifications, but never invoke tools.
    if let Some(result) = message.get("result") {
        return only(&["jsonrpc", "id", "result"])
            && message.get("id").is_some()
            && valid_params(result);
    }
    only(&["jsonrpc", "id", "error"])
        && safe_integer(&message["error"]["code"])
        && message["error"]["message"].is_string()
}

async fn handle(State(service): State<Arc<Service>>, req: Request) -> Response {
    let headers = req.headers();
    if headers.get_all(header::HOST).iter().count() != 1 || !loopback(field(headers, "host")) {
        return (StatusCode::FORBIDDEN, "forbidden").into_response();
    }
    match req.uri().path() {
        "/health" => {
            return match service
                .host
                .request("mcp.guest", json!({}))
                .await
                .and_then(|r| r.result)
            {
                Some(guest) => json_response(
                    StatusCode::OK,
                    Health {
                        ok: true,
                        app: "Larto",
                        version: &service.version,
                        guest,
                    },
                ),
                _ => (StatusCode::SERVICE_UNAVAILABLE, "host unavailable").into_response(),
            }
        }
        "/mcp" => {}
        _ => return (StatusCode::NOT_FOUND, "not found").into_response(),
    }
    let accepts = |mime: &str| {
        headers
            .get_all(header::ACCEPT)
            .iter()
            .any(|v| v.to_str().is_ok_and(|value| value.contains(mime)))
    };
    match *req.method() {
        Method::GET => {
            if !accepts("text/event-stream") {
                return reject(
                    StatusCode::NOT_ACCEPTABLE,
                    -32000,
                    "Not Acceptable: Client must accept text/event-stream",
                );
            }
            if let Some(response) = invalid_version(headers) {
                return response;
            }
            return Sse::new(stream::pending::<Result<Event, Infallible>>())
                .keep_alive(KeepAlive::default())
                .into_response();
        }
        Method::DELETE => {
            return invalid_version(headers).unwrap_or_else(|| StatusCode::OK.into_response());
        }
        Method::POST => {}
        _ => {
            let mut response = reject(
                StatusCode::METHOD_NOT_ALLOWED,
                -32000,
                "Method not allowed.",
            );
            response
                .headers_mut()
                .insert(header::ALLOW, "GET, POST, DELETE".parse().unwrap());
            return response;
        }
    }
    if !accepts("text/event-stream") || !accepts("application/json") {
        return reject(
            StatusCode::NOT_ACCEPTABLE,
            -32000,
            "Not Acceptable: Client must accept both application/json and text/event-stream",
        );
    }
    if headers.get_all(header::CONTENT_TYPE).iter().count() != 1
        || !field(headers, "content-type")
            .split(';')
            .next()
            .unwrap_or_default()
            .trim()
            .eq_ignore_ascii_case("application/json")
    {
        return reject(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            -32000,
            "Unsupported Media Type: Content-Type must be application/json",
        );
    }
    let version_error = invalid_version(headers);
    let bytes = match tokio::time::timeout(
        Duration::from_secs(30),
        to_bytes(req.into_body(), MAX_REQUEST),
    )
    .await
    {
        Ok(Ok(bytes)) => bytes,
        Ok(Err(_)) => {
            return reject(
                StatusCode::PAYLOAD_TOO_LARGE,
                -32600,
                "Invalid request body",
            )
        }
        Err(_) => return StatusCode::REQUEST_TIMEOUT.into_response(),
    };
    let mut messages = match serde_json::from_slice(&bytes) {
        Ok(Value::Array(batch)) => batch,
        Ok(single) => vec![single],
        Err(_) => return reject(StatusCode::BAD_REQUEST, -32700, "Parse error: Invalid JSON"),
    };
    if !messages.iter().all(valid_message) {
        return reject(
            StatusCode::BAD_REQUEST,
            -32700,
            "Parse error: Invalid JSON-RPC message",
        );
    }
    if messages
        .iter()
        .any(|m| m["method"] == "initialize" && m.get("id").is_some())
    {
        if messages.len() != 1 {
            return reject(
                StatusCode::BAD_REQUEST,
                -32600,
                "Invalid Request: Only one initialization request is allowed",
            );
        }
    } else if let Some(response) = version_error {
        return response;
    }
    messages.retain(|m| m.get("id").is_some() && m["method"].is_string());
    if messages.is_empty() {
        return StatusCode::ACCEPTED.into_response();
    }
    let replies = stream::iter(messages)
        .map(move |message| {
            let service = service.clone();
            async move {
                let reply = service.dispatch(message).await;
                Ok::<_, Infallible>(Event::default().event("message").data(reply))
            }
        })
        .buffer_unordered(16);
    Sse::new(replies)
        .keep_alive(KeepAlive::default())
        .into_response()
}

// Keep ordinary reads valid tools/call requests even for an older host. A
// missing arguments object on a log tool is an SDK error, unlike an empty one.
fn tool_params(mut params: Value) -> Value {
    let Some(fields) = params.as_object().filter(|fields| fields.len() == 2) else {
        return params;
    };
    let (Some(name), Some(args)) = (
        fields.get("name").and_then(Value::as_str),
        fields.get("arguments").and_then(Value::as_object),
    ) else {
        return params;
    };
    let (mut limit, max) = match name {
        "get_state" | "list_devices" if args.is_empty() => return json!({"name":name}),
        "get_console" => (100, 500),
        "get_jsapi_log" => (100, 300),
        "network_log" => (50, 300),
        _ => return params,
    };
    // Validate the entire request before adding defaults. Metadata, unknown
    // fields and invalid arguments must reach the SDK without partial rewrites.
    for (key, value) in args {
        match (name, key.as_str()) {
            (_, "limit") => {
                // The SDK accepts integral JSON numbers such as 1.0 and 1e2.
                let Some(n) = value.as_f64() else {
                    return params;
                };
                if n.fract() != 0.0 || !(1.0..=f64::from(max)).contains(&n) {
                    return params;
                }
                limit = n as u32;
            }
            ("get_console", "level")
                if matches!(
                    value.as_str(),
                    Some("verbose" | "info" | "warning" | "error")
                ) => {}
            ("network_log", "filter")
                if matches!(
                    value.as_str(),
                    Some("all" | "failed" | "slow" | "pending" | "xhr")
                ) => {}
            _ => return params,
        }
    }
    if name == "network_log" && !args.contains_key("filter") {
        params["arguments"]["filter"] = json!("all");
    }
    params["arguments"]["limit"] = json!(limit);
    params
}

impl Service {
    async fn dispatch(&self, mut message: Value) -> String {
        let id = message["id"].take();
        let params = message["params"].take();
        let result = match message["method"].as_str().unwrap_or_default() {
            "initialize" => {
                let Some(version) = params["protocolVersion"].as_str() else {
                    return error(id, -32603, "Invalid initialization parameters").to_string();
                };
                if !params["capabilities"].is_object()
                    || !params["clientInfo"]["name"].is_string()
                    || !params["clientInfo"]["version"].is_string()
                {
                    return error(id, -32603, "Invalid initialization parameters").to_string();
                }
                json!({
                    "protocolVersion": if VERSIONS.contains(&version) { version } else { VERSIONS[0] },
                    "capabilities":{"tools":{"listChanged":true}},
                    "serverInfo":{"name":"larto","version":self.version}
                })
            }
            "ping" => json!({}),
            "tools/list" => self.catalog.clone(),
            "tools/call" => {
                // The public catalog is also the allowlist. Never dispatch arbitrary HTTP
                // methods to the main process, including private host control messages.
                if let Some(name) = params["name"].as_str() {
                    if !self.catalog["tools"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .any(|t| t["name"] == name)
                    {
                        return json!({"jsonrpc":"2.0","id":id,"result":{"isError":true,"content":[{
                            "type":"text","text":format!("MCP error -32602: Tool {name} not found")
                        }]}}).to_string();
                    }
                }
                if let Some(mut reply) = self.host.request("mcp.tool", tool_params(params)).await {
                    reply.id = id;
                    return serde_json::to_string(&reply).expect("serializable host response");
                }
                return error(id, -32603, "Tool host unavailable or timed out").to_string();
            }
            _ => return error(id, -32601, "Method not found").to_string(),
        };
        json!({"jsonrpc":"2.0","id":id,"result":result}).to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;

    fn service() -> Arc<Service> {
        let (host, _) = Host::channel();
        Arc::new(Service {
            version: "test".into(),
            catalog: serde_json::from_str(CATALOG).unwrap(),
            host,
        })
    }

    #[test]
    fn only_parameterless_reads_drop_empty_arguments() {
        for name in ["get_state", "list_devices"] {
            let simple = json!({"name":name});
            assert_eq!(tool_params(json!({"name":name,"arguments":{}})), simple);
            for original in [
                simple,
                json!({"name":name,"arguments":null}),
                json!({"name":name,"arguments":[]}),
                json!({"name":name,"arguments":{"other":1}}),
                json!({"name":name,"arguments":{},"task":{}}),
                json!({"name":name,"arguments":{},"_meta":{}}),
            ] {
                assert_eq!(tool_params(original.clone()), original);
            }
        }
        for original in [
            json!({"name":"clear_console","arguments":{}}),
            json!({"name":"set_zoom","arguments":{}}),
        ] {
            assert_eq!(tool_params(original.clone()), original);
        }
    }

    #[test]
    fn plain_log_reads_fill_defaults_on_the_existing_tool_pipe() {
        for (name, expected) in [
            ("get_console", json!({"limit":100})),
            ("get_jsapi_log", json!({"limit":100})),
            ("network_log", json!({"filter":"all","limit":50})),
        ] {
            let params = json!({"name":name,"arguments":expected});
            assert_eq!(tool_params(json!({"name":name,"arguments":{}})), params);
            assert_eq!(tool_params(params.clone()), params);
        }
        for level in ["verbose", "info", "warning", "error"] {
            assert_eq!(
                tool_params(
                    json!({"name":"get_console","arguments":{"level":level,"limit":500.0}})
                ),
                json!({"name":"get_console","arguments":{"level":level,"limit":500}})
            );
        }
        for filter in ["all", "failed", "slow", "pending", "xhr"] {
            assert_eq!(
                tool_params(json!({"name":"network_log","arguments":{"filter":filter}})),
                json!({"name":"network_log","arguments":{"filter":filter,"limit":50}})
            );
        }
    }

    #[test]
    fn unrecognized_log_calls_preserve_the_original_sdk_input() {
        for name in ["network_log", "get_console", "get_jsapi_log"] {
            for original in [
                json!({"name":name}),
                json!({"name":name,"arguments":null}),
                json!({"name":name,"arguments":[]}),
                json!({"name":name,"arguments":{},"_meta":{}}),
                json!({"name":name,"arguments":{},"task":{}}),
                json!({"name":name,"arguments":{},"other":1}),
                json!({"name":name,"arguments":{"extra":true}}),
                json!({"name":name,"arguments":{"level":"error","filter":"all"}}),
            ] {
                assert_eq!(tool_params(original.clone()), original);
            }
            let max = if name == "get_console" { 500 } else { 300 };
            for limit in [
                json!(0),
                json!(max + 1),
                json!(2.5),
                json!("1"),
                Value::Null,
            ] {
                let original = json!({"name":name,"arguments":{"limit":limit}});
                assert_eq!(tool_params(original.clone()), original);
            }
        }
        for original in [
            json!({"name":"network_log","arguments":{"filter":"other"}}),
            json!({"name":"get_console","arguments":{"level":null}}),
            json!({"name":"get_jsapi_log","arguments":{"level":"error"}}),
        ] {
            assert_eq!(tool_params(original.clone()), original);
        }
    }

    #[test]
    fn checks_entire_loopback_host_including_optional_port() {
        for valid in ["localhost", "127.0.0.1:17331", "[::1]:65535"] {
            assert!(loopback(valid));
        }
        for invalid in [
            "",
            "127.0.0.2",
            "localhost:",
            "localhost.example",
            "127.0.0.1:80@example.org",
            "[::1]:65536",
            "0.0.0.0",
        ] {
            assert!(!loopback(invalid));
        }
    }

    #[tokio::test]
    async fn discovery_is_stateless_and_requires_no_host_callback() {
        let server = service();
        let reply = server.dispatch(json!({"method":"initialize","id":"init","params":{
            "protocolVersion":"unknown","capabilities":{},"clientInfo":{"name":"test","version":"0"}
        }})).await;
        let init: Value = serde_json::from_str(&reply).unwrap();
        assert_eq!(init["id"], "init");
        assert_eq!(init["result"]["protocolVersion"], VERSIONS[0]);
        assert_eq!(init["result"]["serverInfo"]["name"], "larto");
        let list = server.dispatch(json!({"method":"tools/list","id":0})).await;
        let reply: Value = serde_json::from_str(&list).unwrap();
        assert_eq!(reply["id"], 0);
        assert_eq!(reply["result"]["tools"].as_array().unwrap().len(), 19);
    }

    #[tokio::test]
    async fn private_methods_are_not_routable_over_mcp() {
        for method in [
            "mcp.guest",
            "mcp.tool",
            "settings.save",
            "account.load",
            "account.save",
            "account.clear",
            "logs.append",
            "http.prepare",
        ] {
            let reply = service()
                .dispatch(json!({"method":method,"id":"private"}))
                .await;
            let value: Value = serde_json::from_str(&reply).unwrap();
            assert_eq!(value["error"]["code"], -32601);
            let unknown = service()
                .dispatch(json!({"method":"tools/call","id":1,"params":{"name":method}}))
                .await;
            let value: Value = serde_json::from_str(&unknown).unwrap();
            assert_eq!(value["result"]["isError"], true);
        }
    }

    #[tokio::test]
    async fn notification_and_bad_batch_never_reach_the_host() {
        let (host, mut calls) = Host::channel();
        let state = Arc::new(Service {
            version: "test".into(),
            catalog: serde_json::from_str(CATALOG).unwrap(),
            host,
        });
        let notify = json!({"jsonrpc":"2.0","method":"tools/call","params":{"name":"clear_cache"}});
        let mut call = notify.clone();
        call["id"] = json!(1);
        for (body, status) in [
            (notify, StatusCode::ACCEPTED),
            (json!([call,{"jsonrpc":"1.0"}]), StatusCode::BAD_REQUEST),
        ] {
            let req = Request::post("/mcp")
                .header("host", "localhost")
                .header("accept", "application/json, text/event-stream")
                .header("content-type", "application/json")
                .body(Body::from(body.to_string()))
                .unwrap();
            let response = handle(State(state.clone()), req).await;
            assert_eq!(response.status(), status);
            assert!(calls.try_recv().is_err());
        }
    }
}
