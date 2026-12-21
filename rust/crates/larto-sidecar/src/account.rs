//! Fixed v1 account file. The host owns safeStorage, the keyring and all live cookies.
//! No credential decryption, arbitrary paths or other RPC methods in this mode.
use super::{params_object, required_string, storage, DispatchError};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{fs, io, path::Path};

const FILE: &str = "account.json";

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct User {
    id: String,
    name: String,
    #[serde(default)]
    display_name: String,
    #[serde(default)]
    avatar: String,
    #[serde(default)]
    login_credential_id: String,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Tenant {
    id: String,
    name: String,
    user_id: String,
    #[serde(default)]
    avatar: String,
    #[serde(default)]
    brand: String,
    #[serde(default)]
    is_login: bool,
    #[serde(default)]
    credential_id: String,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Account {
    env: String,
    user: User,
    tenant: Tenant,
    #[serde(default)]
    tenant_list: Vec<Tenant>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Record {
    version: u8,
    env: Option<String>,
    session_enc: Option<String>,
    session_list_enc: Option<String>,
    extra_enc: Option<String>,
    account: Option<Account>,
}

const CLEARED: Record = Record {
    version: 1,
    env: None,
    session_enc: None,
    session_list_enc: None,
    extra_enc: None,
    account: None,
};

// Check the wire encoding only. Only Electron can determine whether the bytes decrypt.
fn encoded(value: &str) -> bool {
    let data = value.trim_end_matches('=');
    !data.is_empty()
        && value.len().is_multiple_of(4)
        && value.len() - data.len() <= 2
        && data
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'+' | b'/'))
}

fn valid(contents: &str, allow_cleared: bool) -> bool {
    let Ok(record) = serde_json::from_str::<Record>(contents) else {
        return false;
    };
    // Serde also accepts positional arrays for a struct. The Electron v1 schema
    // requires named objects at every level; never replace a usable record with one
    // the host will reject. Parsing Record above also rejects duplicate fields.
    let Ok(Value::Object(fields)) = serde_json::from_str::<Value>(contents) else {
        return false;
    };
    if record.version != 1 {
        return false;
    }
    match (record.env.as_deref(), record.account) {
        (Some(env @ ("feishu" | "lark")), Some(account)) => {
            let info = &fields["account"];
            account.env == env
                && info["user"].is_object()
                && info["tenant"].is_object()
                && info["tenantList"]
                    .as_array()
                    .is_none_or(|list| list.iter().all(Value::is_object))
                && record.session_enc.as_deref().is_some_and(encoded)
                && record.session_list_enc.as_deref().is_some_and(encoded)
                && record.extra_enc.as_deref().is_none_or(encoded)
        }
        (None, None) => {
            allow_cleared
                && record.session_enc.is_none()
                && record.session_list_enc.is_none()
                && record.extra_enc.is_none()
        }
        _ => false,
    }
}

pub(super) fn dispatch(
    method: &str,
    params: &Value,
    profile: Option<&Path>,
) -> Result<Value, DispatchError> {
    if !matches!(method, "account.load" | "account.save" | "account.clear") {
        return Err(DispatchError {
            code: -32601,
            message: "Method not found".into(),
        });
    }
    let dir = storage::profile_dir(profile)?;
    let params = params_object(params)?;
    let invalid = || DispatchError::invalid_params("invalid account parameters");
    match method {
        "account.load" if params.is_empty() => {
            match fs::symlink_metadata(dir.join(FILE)) {
                Ok(info) if !info.is_file() => {
                    return Err(storage::storage_error(io::ErrorKind::InvalidInput.into()))
                }
                Err(e) if e.kind() != io::ErrorKind::NotFound => {
                    return Err(storage::storage_error(e))
                }
                _ => {}
            }
            let contents = storage::load(dir, FILE).map_err(storage::storage_error)?;
            // Never reflect arbitrary files or a malformed/legacy plaintext field onto the pipe.
            if contents.as_deref().is_some_and(|s| !valid(s, true)) {
                return Err(storage::storage_error(io::ErrorKind::InvalidData.into()));
            }
            return Ok(json!({ "contents": contents }));
        }
        "account.save" if params.len() == 1 => {
            let contents = required_string(params, "contents")?;
            if !valid(contents, false) {
                return Err(invalid());
            }
            storage::save(dir, FILE, contents)
        }
        "account.clear" if params.is_empty() => {
            // Keep the empty v1 record so a subsequent launch can't re-import an older profile.
            let empty =
                serde_json::to_string_pretty(&CLEARED).expect("empty record is serializable");
            storage::save(dir, FILE, &empty)
        }
        _ => return Err(invalid()),
    }
    .map_err(storage::storage_error)?;
    Ok(json!({ "ok": true }))
}
