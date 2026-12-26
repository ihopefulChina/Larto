//! Fixed v1 account file. The host owns safeStorage, the keyring and all live cookies.
//! No credential decryption, arbitrary paths or other RPC methods in this mode.
use super::{params_object, required_string, storage, DispatchError};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{borrow::Cow, collections::HashSet, fs, io, path::Path};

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
    #[serde(default)]
    version: u8,
    env: Option<String>,
    session_enc: Option<String>,
    session_list_enc: Option<String>,
    extra_enc: Option<Value>,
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

// Preserve the order and login flag of the first eligible row, just like
// the live tenant picker. A bound identity alone never grants a login.
fn restore_tenants(account: &Account, info: &mut Value) -> bool {
    if account.tenant_list.is_empty() {
        return false;
    }
    let mut seen = HashSet::new();
    let mut rows = Vec::new();
    let current = account.user.id.as_str();
    for (index, row) in account.tenant_list.iter().enumerate() {
        let id = row.user_id.as_str();
        if id == current {
            if seen.insert(id) {
                rows.push(info["tenant"].clone());
            }
            continue;
        }
        let brand = row.brand.as_str();
        let allowed = brand.is_empty()
            || matches!(
                (account.env.as_str(), brand),
                ("feishu", "feishu" | "feishu-pre" | "feishu-boe")
                    | ("lark", "lark" | "lark-pre" | "lark-boe")
            );
        if allowed && !id.is_empty() && seen.insert(id) {
            rows.push(info["tenantList"][index].clone());
        }
    }
    if !rows.is_empty() && !seen.contains(current) {
        rows.insert(0, info["tenant"].clone());
    }
    if info["tenantList"].as_array() == Some(&rows) {
        return false;
    }
    info["tenantList"] = Value::Array(rows);
    true
}

// Never rewrite a file on read or return malformed optional cookie bytes to the host.
fn checked(contents: &str, reading: bool) -> Option<Cow<'_, str>> {
    let record = serde_json::from_str::<Record>(contents).ok()?;
    // Serde also accepts positional arrays for a struct. The Electron v1 schema
    // requires named objects at every level; never replace a usable record with one
    // the host will reject. Parsing Record above also rejects duplicate fields.
    let Value::Object(mut fields) = serde_json::from_str::<Value>(contents).ok()? else {
        return None;
    };
    let legacy = reading && !fields.contains_key("version") && record.account.is_some();
    if record.version != 1 && !legacy {
        return None;
    }
    let damaged_extra = record
        .extra_enc
        .as_ref()
        .is_some_and(|data| !data.as_str().is_some_and(encoded));
    let valid = match (record.env.as_deref(), record.account.as_ref()) {
        (Some(env @ ("feishu" | "lark")), Some(account)) => {
            let info = &fields["account"];
            account.env == env
                && account.user.id == account.tenant.user_id
                && !matches!(
                    (env, account.tenant.brand.as_str()),
                    ("feishu", "lark" | "lark-pre" | "lark-boe")
                        | ("lark", "feishu" | "feishu-pre" | "feishu-boe")
                )
                && info["user"].is_object()
                && info["tenant"].is_object()
                && info["tenantList"]
                    .as_array()
                    .is_none_or(|list| list.iter().all(Value::is_object))
                && record.session_enc.as_deref().is_some_and(encoded)
                && record.session_list_enc.as_deref().is_some_and(encoded)
                && (reading || !damaged_extra)
        }
        (None, None) => {
            reading
                && ["account", "env", "sessionEnc", "sessionListEnc"]
                    .iter()
                    .all(|key| fields.contains_key(*key))
                && record.session_enc.is_none()
                && record.session_list_enc.is_none()
                && record.extra_enc.is_none()
        }
        _ => false,
    };
    if !valid {
        return None;
    }
    let tenants_changed = reading
        && record.account.as_ref().is_some_and(|account| {
            fields
                .get_mut("account")
                .is_some_and(|info| restore_tenants(account, info))
        });
    if !legacy && !damaged_extra && !tenants_changed {
        return Some(Cow::Borrowed(contents));
    }
    fields.insert("version".into(), json!(1));
    if damaged_extra {
        fields.insert("extraEnc".into(), Value::Null);
    }
    Some(Cow::Owned(Value::Object(fields).to_string()))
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
            // Never reflect arbitrary files or a plaintext field onto the pipe.
            let result = contents
                .as_deref()
                .map(|s| {
                    checked(s, true)
                        .ok_or_else(|| storage::storage_error(io::ErrorKind::InvalidData.into()))
                })
                .transpose()?;
            return Ok(json!({ "contents": result }));
        }
        "account.save" if params.len() == 1 => {
            let contents = required_string(params, "contents")?;
            if checked(contents, false).is_none() {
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
