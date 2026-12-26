//! Build the public part of a request. Only the host knows the session, guest URL,
//! signature, OAuth state, tenant credentials and the real server response.
use crate::settings::FeishuEnv;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;

fn passport_origin(env: FeishuEnv) -> &'static str {
    match env {
        FeishuEnv::Feishu => "https://passport.feishu.cn",
        FeishuEnv::Lark => "https://passport.larksuite.com",
    }
}

fn open_origin(env: FeishuEnv) -> &'static str {
    match env {
        FeishuEnv::Feishu => "https://open.feishu.cn",
        FeishuEnv::Lark => "https://open.larksuite.com",
    }
}

/// The passport UI follows the selected language. The success page follows
/// the brand independently. No live navigation or account input is required.
pub fn login_routes() -> Value {
    let brand = |env, success_lang: &str| {
        let success = format!(
            "{}/miniprogram/api/v4/opdev_ide/pages/success.html?lang={success_lang}",
            open_origin(env)
        );
        let login = |lang: &str| {
            let query = url::form_urlencoded::Serializer::new(String::new())
                .append_pair("app_id", "7")
                .append_pair("redirect_uri", &success)
                .append_pair("lang", lang)
                .finish();
            format!("{}/accounts/page/login?{query}", passport_origin(env))
        };
        json!({"zh-CN": login("zh-CN"), "en-US": login("en-US")})
    };
    json!({
        "feishu": brand(FeishuEnv::Feishu, "zh-CN"),
        "lark": brand(FeishuEnv::Lark, "en-US")
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HttpInput {
    version: String,
    method: Method,
    has_body: bool,
    passport: Option<Passport>,
}

#[derive(Clone, Copy, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "UPPERCASE")]
pub enum Method {
    Get,
    Post,
    Put,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Passport {
    env: FeishuEnv,
    locale: Locale,
    operation: PassportOperation,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum PassportOperation {
    User,
    WebList,
    UserCenter,
    Switch,
}

#[derive(Deserialize)]
enum Locale {
    #[serde(rename = "zh-CN")]
    Zh,
    #[serde(rename = "en-US")]
    En,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    method: Method,
    headers: BTreeMap<&'static str, String>,
    timeout_ms: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    body: Option<Value>,
}

pub fn prepare(input: HttpInput) -> Result<Request, &'static str> {
    if input.version.is_empty() || input.version.chars().any(char::is_control) {
        return Err("invalid application version");
    }
    let mut headers = BTreeMap::from([
        ("Accept", "application/json".to_owned()),
        ("User-Agent", format!("opdev-ide/{} Larto", input.version)),
        ("X-Device-Info", "platform=websdk".to_owned()),
    ]);
    if input.has_body {
        headers.insert("Content-Type", "application/json".into());
    }
    let mut request = Request {
        method: input.method,
        headers,
        timeout_ms: 15_000,
        url: None,
        body: None,
    };
    if let Some(passport) = input.passport {
        let lang = match passport.locale {
            Locale::Zh => "zh-CN",
            Locale::En => "en-US",
        };
        request.headers.extend([
            ("X-Api-Version", "1.0.0".into()),
            ("X-App-Id", "7".into()),
            ("X-Locale", lang.into()),
            ("X-Terminal-Type", "2".into()),
            ("Accept-Language", lang.into()),
        ]);
        let base = passport_origin(passport.env);
        let (method, path, body) = match passport.operation {
            PassportOperation::User => (Method::Get, "/accounts/web/user?app_id=7", None),
            PassportOperation::Switch => (Method::Post, "/accounts/web/switch", None),
            PassportOperation::WebList => (
                Method::Post,
                "/accounts/security/user/web_list",
                Some(json!({"app_id": 7})),
            ),
            PassportOperation::UserCenter => (
                Method::Post,
                "/accounts/security/user/user_center",
                Some(json!({"app_id": 7})),
            ),
        };
        if input.method != method || input.has_body != (method == Method::Post) {
            return Err("invalid passport request");
        }
        request.url = Some(format!("{base}{path}"));
        request.body = body;
    }
    Ok(request)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OpenApiInput {
    version: String,
    env: FeishuEnv,
    action: Action,
}

#[derive(Deserialize)]
#[serde(
    tag = "operation",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Action {
    Config {
        app_id: String,
        js_api_list: Vec<String>,
        timestamp: Value,
    },
    RequestAuthCode {
        app_id: String,
    },
    RequestAccess {
        app_id: String,
        scope_list: Vec<String>,
    },
    ConfirmAccess {
        app_id: String,
        scope_list: Vec<String>,
    },
    PushPcPreview {
        app_id: Option<String>,
    },
}

pub fn prepare_openapi(input: OpenApiInput) -> Result<Request, &'static str> {
    let base = open_origin(input.env);
    let access = |app_id: String, scope_list: Vec<String>| {
        json!({
            "app_id": app_id,
            "scope": scope_list.join(" "),
            "open_app_type": 2,
        })
    };
    let (method, path, body) = match input.action {
        Action::Config {
            app_id,
            js_api_list,
            timestamp,
        } => {
            if !timestamp.is_string() && !timestamp.is_number() {
                return Err("invalid timestamp");
            }
            (
                Method::Post,
                "/openapi/jssdk/verify",
                json!({"app_id":app_id, "js_api_list":js_api_list, "timestamp":timestamp}),
            )
        }
        Action::RequestAuthCode { app_id } => (
            Method::Post,
            "/open-platform/api/LoginH5",
            json!({"appid":app_id}),
        ),
        Action::RequestAccess { app_id, scope_list } => (
            Method::Post,
            "/authen/v1/get_auth_info_inner",
            access(app_id, scope_list),
        ),
        Action::ConfirmAccess { app_id, scope_list } => (
            Method::Post,
            "/authen/v1/confirm_inner",
            access(app_id, scope_list),
        ),
        Action::PushPcPreview { app_id } => (
            Method::Put,
            "/miniprogram/api/v4/h5/push_preview",
            json!({"app_id":app_id.unwrap_or_default()}),
        ),
    };
    let mut request = prepare(HttpInput {
        version: input.version,
        method,
        has_body: true,
        passport: None,
    })?;
    request.url = Some(format!("{base}{path}"));
    request.body = Some(body);
    Ok(request)
}
