//! Fixed destinations in the host's profile. Settings stay as text so the host can repair
//! individual invalid keys and preserve the exact JSON representation accepted by its schema.
use super::{required_string, DispatchError};
use serde_json::{json, Map, Value};
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::Path;

const MAX_LOG_BYTES: u64 = 5 * 1024 * 1024;

pub(super) fn dispatch(
    profile: Option<&Path>,
    method: &str,
    params: &Map<String, Value>,
) -> Result<Value, DispatchError> {
    let dir = profile_dir(profile)?;
    let result = match method {
        "settings.load" if params.is_empty() => {
            let path = dir.join("settings.json");
            match fs::symlink_metadata(&path) {
                Ok(meta) if meta.is_file() => {
                    fs::read_to_string(path).map(|contents| json!({"contents":contents}))
                }
                Ok(_) => Err(io::Error::new(
                    io::ErrorKind::InvalidInput,
                    "settings is not a regular file",
                )),
                Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(json!({"contents":null})),
                Err(err) => Err(err),
            }
        }
        "settings.save" | "settings.save_checked" => {
            let expected = match (method, params.len(), params.get("expected")) {
                ("settings.save", 1, None) => None,
                ("settings.save_checked", 2, Some(Value::Null)) => Some(None),
                ("settings.save_checked", 2, Some(Value::String(text))) => {
                    Some(Some(text.as_bytes()))
                }
                _ => return Err(DispatchError::invalid_params("invalid settings revision")),
            };
            let contents = required_string(params, "contents")?;
            if !matches!(
                serde_json::from_str::<Value>(contents),
                Ok(Value::Object(_))
            ) {
                return Err(DispatchError::invalid_params(
                    "expected a settings JSON object",
                ));
            }
            write_checked(dir, "settings.json", contents, |path| {
                let Some(expected) = expected else {
                    return Ok(true);
                };
                match fs::symlink_metadata(path) {
                    Ok(meta) if meta.file_type().is_symlink() => Ok(false),
                    Ok(meta) if !meta.is_file() => Err(io::Error::new(
                        io::ErrorKind::InvalidInput,
                        "settings is not a regular file",
                    )),
                    Ok(_) => fs::read(path).map(|current| Some(current.as_slice()) == expected),
                    Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(expected.is_none()),
                    Err(err) => Err(err),
                }
            })
            .map(|written| {
                if written {
                    json!({"ok":true})
                } else {
                    json!({"changed":true})
                }
            })
        }
        "logs.append" if params.len() == 1 => {
            let line = required_string(params, "line")?;
            append(dir, line).map(|size| json!({ "size": size }))
        }
        _ => {
            return Err(DispatchError::invalid_params(
                "unexpected storage parameters",
            ))
        }
    };
    result.map_err(storage_error)
}

pub(super) fn profile_dir(profile: Option<&Path>) -> Result<&Path, DispatchError> {
    profile
        .filter(|dir| dir.is_absolute())
        .ok_or_else(|| DispatchError {
            code: -32001,
            message: "storage profile unavailable".into(),
        })
}

pub(super) fn storage_error(err: io::Error) -> DispatchError {
    DispatchError {
        code: -32002,
        // No paths, settings or log payloads in diagnostics.
        message: format!("storage operation failed: {:?}", err.kind()),
    }
}

pub(super) fn load(dir: &Path, name: &str) -> io::Result<Option<String>> {
    match fs::read_to_string(dir.join(name)) {
        Ok(contents) => Ok(Some(contents)),
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(err),
    }
}

pub(super) fn save(dir: &Path, name: &str, contents: &str) -> io::Result<()> {
    write_checked(dir, name, contents, |_| Ok(true)).map(|_| ())
}

fn write_checked(
    dir: &Path,
    name: &str,
    contents: &str,
    unchanged: impl FnOnce(&Path) -> io::Result<bool>,
) -> io::Result<bool> {
    fs::create_dir_all(dir)?;
    let tmp = dir.join(format!("{name}.{}.tmp", std::process::id()));
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(&tmp)?;
    let result = file
        .write_all(contents.as_bytes())
        .and_then(|()| file.sync_all());
    drop(file);
    // Compare after syncing the candidate to minimize the interval before rename.
    let path = dir.join(name);
    let result = result.and_then(|()| {
        if !unchanged(&path)? {
            return Ok(false);
        }
        fs::rename(&tmp, &path)?;
        Ok(true)
    });
    if !matches!(result, Ok(true)) {
        let _ = fs::remove_file(&tmp);
    }
    result
}

fn append(dir: &Path, line: &str) -> io::Result<u64> {
    let logs = dir.join("logs");
    fs::create_dir_all(&logs)?;
    let path = logs.join("main.log");
    let mut size = match fs::metadata(&path) {
        Ok(meta) => meta.len(),
        Err(err) if err.kind() == io::ErrorKind::NotFound => 0,
        Err(err) => return Err(err),
    };
    if size > MAX_LOG_BYTES {
        fs::rename(&path, logs.join("main.log.1"))?;
        size = 0;
    }
    let mut file = OpenOptions::new().create(true).append(true).open(path)?;
    if let Err(error) = file.write_all(line.as_bytes()) {
        let _ = file.set_len(size);
        return Err(error);
    }
    Ok(size + line.len() as u64)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::handle_line_in;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicUsize, Ordering};

    struct Profile(PathBuf);

    impl Profile {
        fn new() -> Self {
            static NEXT: AtomicUsize = AtomicUsize::new(0);
            let path = std::env::temp_dir().join(format!(
                "larto-存储-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir(&path).unwrap();
            Self(path)
        }

        fn account(&self, method: &str, params: Value) -> Value {
            let request = json!({"jsonrpc":"2.0","id":1,"method":method,"params":params});
            let reply = crate::handle_account_line_in(&request.to_string(), Some(&self.0))
                .unwrap()
                .unwrap();
            serde_json::from_str(&reply).unwrap()
        }

        fn rpc(&self, method: &str, params: Value) -> Value {
            let request = json!({"jsonrpc":"2.0","id":7,"method":method,"params":params});
            let reply = handle_line_in(&request.to_string(), Some(&self.0))
                .unwrap()
                .unwrap();
            serde_json::from_str(&reply).unwrap()
        }
    }

    impl Drop for Profile {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn only_the_host_can_select_a_profile_and_filenames() {
        let line = r#"{"id":1,"jsonrpc":"2.0","method":"settings.load"}"#;
        for dir in [None, Some(Path::new("relative"))] {
            let result = handle_line_in(line, dir).unwrap().unwrap();
            let reply: Value = serde_json::from_str(&result).unwrap();
            assert_eq!(reply["error"]["code"], -32001);
        }
        let dir = Profile::new();
        for (method, params) in [
            ("settings.load", json!({"path":"account.json"})),
            (
                "settings.save",
                json!({"contents":"{}", "path":"account.json"}),
            ),
            (
                "logs.append",
                json!({"line":"content", "file":"../other.log"}),
            ),
        ] {
            assert_eq!(dir.rpc(method, params)["error"]["code"], -32602);
        }
        assert_eq!(fs::read_dir(&dir.0).unwrap().count(), 0);
    }

    // Encoding probes only. No real account, usable session or authentication response.
    fn record() -> Value {
        json!({"version":1, "env":"feishu","sessionEnc":"AQI=","sessionListEnc":"AwQ=",
            "account":{"env":"feishu","user":{"id":"","name":"存储检查"},
                "tenant":{"id":"","name":"","userId":""}}})
    }

    #[test]
    fn private_account_scope_has_fixed_methods_and_destination() {
        let dir = Profile::new();
        let line = r#"{"jsonrpc":"2.0","id":1,"method":"account.load"}"#;
        for profile in [None, Some(Path::new("relative"))] {
            let result = crate::handle_account_line_in(line, profile)
                .unwrap()
                .unwrap();
            assert!(result.contains("-32001"));
        }
        for method in ["account.load", "account.save", "account.clear"] {
            assert_eq!(dir.rpc(method, json!({}))["error"]["code"], -32601);
            assert_eq!(
                dir.account(method, json!({"path":"../settings.json"}))["error"]["code"],
                -32602
            );
        }
        for method in [
            "settings.load",
            "logs.append",
            "openapi.prepare",
            "mcp.tool",
        ] {
            assert_eq!(dir.account(method, json!({}))["error"]["code"], -32601);
        }
        assert_eq!(fs::read_dir(&dir.0).unwrap().count(), 0);
    }

    #[test]
    fn account_validation_rejects_conflicting_current_identities_without_touching_the_record() {
        let dir = Profile::new();
        let path = dir.0.join("account.json");
        let save = |data: &Value| dir.account("account.save", json!({"contents":data.to_string()}));
        for brand in ["", "feishu", "feishu-pre", "feishu-boe"] {
            let mut data = record();
            data["account"]["tenant"]["brand"] = json!(brand);
            assert_eq!(save(&data)["result"]["ok"], true);
        }
        let previous = fs::read_to_string(&path).unwrap();
        for (field, value) in [
            ("userId", "other-user"),
            ("brand", "lark"),
            ("brand", "lark-boe"),
            ("brand", "lark-pre"),
        ] {
            let mut data = record();
            data["account"]["tenant"][field] = json!(value);
            assert_eq!(save(&data)["error"]["code"], -32602);
            assert_eq!(fs::read_to_string(&path).unwrap(), previous);
            fs::write(&path, data.to_string()).unwrap();
            assert_eq!(
                dir.account("account.load", json!({}))["error"]["code"],
                -32002
            );
            fs::write(&path, &previous).unwrap();
        }
    }

    #[test]
    fn account_round_trip_preserves_v1_and_replaces_all_fields_on_clear() {
        let dir = Profile::new();
        let path = dir.0.join("account.json");
        assert_eq!(
            dir.account("account.load", json!({}))["result"],
            json!({"contents":null})
        );
        let mut data = record();
        for env in ["feishu", "lark"] {
            data["env"] = json!(env);
            data["account"]["env"] = json!(env);
            let contents = serde_json::to_string_pretty(&data).unwrap();
            assert_eq!(
                dir.account("account.save", json!({"contents":contents}))["result"],
                json!({"ok":true})
            );
            assert_eq!(
                dir.account("account.load", json!({}))["result"]["contents"],
                contents
            );
            assert_eq!(fs::read_to_string(&path).unwrap(), contents);
            data["extraEnc"] = json!("BQY=");
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(&path).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
        for _ in 0..2 {
            assert_eq!(
                dir.account("account.clear", json!({}))["result"],
                json!({"ok":true})
            );
            let empty = fs::read_to_string(&path).unwrap();
            assert_eq!(
                serde_json::from_str::<Value>(&empty).unwrap(),
                json!({"version":1,"env":null,"account":null,"sessionEnc":null,"sessionListEnc":null,"extraEnc":null})
            );
            assert_eq!(
                dir.account("account.load", json!({}))["result"]["contents"],
                empty
            );
        }
        assert_eq!(fs::read_dir(&dir.0).unwrap().count(), 1);
    }

    #[test]
    fn account_load_normalizes_only_legacy_metadata_and_bad_optional_bytes_in_memory() {
        let dir = Profile::new();
        let path = dir.0.join("account.json");
        for (unversioned, damaged) in [(true, false), (false, true), (true, true)] {
            let mut old = record();
            let mut expected = old.clone();
            if unversioned {
                old.as_object_mut().unwrap().remove("version");
            }
            if damaged {
                old["extraEnc"] = json!("not sealed");
                expected["extraEnc"] = Value::Null;
            }
            let text = old.to_string();
            fs::write(&path, &text).unwrap();
            let result = dir.account("account.load", json!({}));
            let body = result["result"]["contents"].as_str().unwrap();
            assert_eq!(serde_json::from_str::<Value>(body).unwrap(), expected);
            assert_eq!(
                dir.account("account.save", json!({"contents":text}))["error"]["code"],
                -32602
            );
            assert_eq!(fs::read_to_string(&path).unwrap(), text);
        }
        let mut old = record();
        old.as_object_mut().unwrap().remove("version");
        for invalid in [
            json!({"version":1}),
            json!({"version":0,"account":null,"env":null,"sessionEnc":null,"sessionListEnc":null}),
            {
                let mut bad = old.clone();
                bad["version"] = json!(0);
                bad
            },
            {
                let mut bad = old.clone();
                bad["sessionEnc"] = json!("not sealed");
                bad
            },
            {
                let mut bad = old;
                bad["cookie"] = json!("not sealed");
                bad
            },
        ] {
            fs::write(&path, invalid.to_string()).unwrap();
            let response = dir.account("account.load", json!({}));
            assert_eq!(response["error"]["code"], -32002);
            assert!(!response.to_string().contains("not sealed"));
        }
    }

    #[test]
    fn restored_tenant_order_preserves_the_first_usable_entry_and_primary_profile() {
        let dir = Profile::new();
        let path = dir.0.join("account.json");
        let mut data = record();
        let primary = json!({"userId":"current","id":"a","name":"Primary"});
        data["account"]["user"]["id"] = json!("current");
        data["account"]["tenant"] = primary.clone();
        let first =
            json!({"userId":"other","id":"b","name":"Bound","brand":"feishu-pre","isLogin":false});
        let mut second = first.clone();
        second["isLogin"] = json!(true);
        let mut foreign = second.clone();
        foreign["brand"] = json!("lark");
        let third = json!({"userId":"another","id":"c","name":"Another"});
        for (list, expected) in [
            (
                json!([foreign, first, second, third]),
                json!([primary, first, third]),
            ),
            (
                json!([first, primary, primary, third]),
                json!([first, primary, third]),
            ),
            (json!([foreign]), json!([])),
        ] {
            data["account"]["tenantList"] = list;
            let original = data.to_string();
            fs::write(&path, &original).unwrap();
            let reply = dir.account("account.load", json!({}));
            let checked: Value =
                serde_json::from_str(reply["result"]["contents"].as_str().unwrap()).unwrap();
            assert_eq!(checked["account"]["tenantList"], expected);
            assert_eq!(fs::read_to_string(&path).unwrap(), original);
        }
    }

    #[test]
    fn non_string_optional_ciphertext_is_not_reflected_or_writable() {
        let dir = Profile::new();
        let path = dir.0.join("account.json");
        for value in [
            json!({"private":"bad-marker"}),
            json!(true),
            json!(3),
            json!(["bad-marker"]),
        ] {
            let mut data = record();
            data["extraEnc"] = value;
            let original = data.to_string();
            fs::write(&path, &original).unwrap();
            let reply = dir.account("account.load", json!({}));
            assert!(!reply.to_string().contains("bad-marker"));
            let checked: Value =
                serde_json::from_str(reply["result"]["contents"].as_str().unwrap()).unwrap();
            assert_eq!(checked["extraEnc"], Value::Null);
            assert_eq!(
                dir.account("account.save", json!({"contents":original}))["error"]["code"],
                -32602
            );
            assert_eq!(fs::read_to_string(&path).unwrap(), original);
        }
    }

    #[test]
    fn invalid_account_data_cannot_replace_the_file_or_leak_in_diagnostics() {
        let dir = Profile::new();
        let path = dir.0.join("account.json");
        fs::write(&path, "private-invalid-input").unwrap();
        let error = dir.account("account.load", json!({}));
        assert_eq!(error["error"]["code"], -32002);
        assert!(!error.to_string().contains("private-invalid-input"));
        for user in [
            json!([]),
            json!(["", "", "", "", ""]),
            json!({"id":"","name":"","avatar":null}),
        ] {
            let mut data = record();
            data["account"]["user"] = user;
            assert_eq!(
                dir.account("account.save", json!({"contents":data.to_string()}))["error"]["code"],
                -32602
            );
        }
        for key in [
            "session",
            "sessionList",
            "extra",
            "cookie",
            "sessionEnc",
            "sessionListEnc",
            "extraEnc",
            "env",
            "version",
            "account",
        ] {
            let mut data = record();
            data[key] = json!("private-invalid-input");
            let result = dir.account("account.save", json!({"contents":data.to_string()}));
            assert_eq!(result["error"]["code"], -32602);
            assert!(!result.to_string().contains("private-invalid-input"));
        }
        let mut data = record();
        data["account"]["user"]["cookie"] = json!("private-invalid-input");
        for input in [
            json!({"contents":data.to_string()}),
            json!({"contents":record().to_string(),"path":"../other"}),
            json!({"contents":"{}"}),
        ] {
            assert_eq!(dir.account("account.save", input)["error"]["code"], -32602);
        }
        assert_eq!(fs::read_to_string(path).unwrap(), "private-invalid-input");
    }

    #[test]
    fn account_commit_failure_removes_partial_files_and_preserves_the_destination() {
        let dir = Profile::new();
        fs::create_dir(dir.0.join("account.json")).unwrap();
        for (method, params) in [
            ("account.save", json!({"contents":record().to_string()})),
            ("account.clear", json!({})),
        ] {
            let reply = dir.account(method, params);
            assert_eq!(reply["error"]["code"], -32002);
            assert!(!reply.to_string().contains("存储检查"));
            assert_eq!(fs::read_dir(&dir.0).unwrap().count(), 1);
        }
    }

    #[cfg(unix)]
    #[test]
    fn account_reads_do_not_follow_links_and_clear_does_not_touch_the_target() {
        let dir = Profile::new();
        let other = dir.0.join("other");
        let contents = record().to_string();
        fs::write(&other, &contents).unwrap();
        std::os::unix::fs::symlink(&other, dir.0.join("account.json")).unwrap();
        assert_eq!(
            dir.account("account.load", json!({}))["error"]["code"],
            -32002
        );
        assert_eq!(
            dir.account("account.clear", json!({}))["result"]["ok"],
            true
        );
        assert_eq!(fs::read_to_string(other).unwrap(), contents);
    }

    #[cfg(unix)]
    #[test]
    fn settings_does_not_follow_links_or_treat_a_dangling_link_as_missing() {
        let dir = Profile::new();
        let target = dir.0.join("other");
        std::os::unix::fs::symlink(&target, dir.0.join("settings.json")).unwrap();
        assert_eq!(dir.rpc("settings.load", json!({}))["error"]["code"], -32002);
        fs::write(&target, "{}").unwrap();
        assert_eq!(dir.rpc("settings.load", json!({}))["error"]["code"], -32002);
        assert_eq!(
            dir.rpc(
                "settings.save_checked",
                json!({"contents":"{ }","expected":"{}"})
            )["result"]["changed"],
            true
        );
        assert_eq!(fs::read_to_string(target).unwrap(), "{}");
    }

    #[test]
    fn settings_checked_write_keeps_new_or_changed_documents() {
        let dir = Profile::new();
        let path = dir.0.join("settings.json");
        let save = |expected: Value| {
            dir.rpc(
                "settings.save_checked",
                json!({"contents":"{}","expected":expected}),
            )
        };
        assert_eq!(save(Value::Null)["result"], json!({"ok":true}));
        assert_eq!(save(Value::Null)["result"], json!({"changed":true}));
        for changed in ["{", "{ }", "\u{feff}{}", "{\"version\":2}"] {
            fs::write(&path, changed).unwrap();
            assert_eq!(save(json!("{}"))["result"], json!({"changed":true}));
            assert_eq!(fs::read_to_string(&path).unwrap(), changed);
            assert_eq!(fs::read_dir(&dir.0).unwrap().count(), 1);
        }
        assert_eq!(save(json!("{\"version\":2}"))["result"], json!({"ok":true}));
        fs::remove_file(&path).unwrap();
        assert_eq!(save(json!("{}"))["result"], json!({"changed":true}));
        assert_eq!(save(json!(true))["error"]["code"], -32602);
        assert_eq!(
            dir.rpc("settings.save_checked", json!({"contents":"{}"}))["error"]["code"],
            -32602
        );
        assert_eq!(fs::read_dir(&dir.0).unwrap().count(), 0);
    }

    #[test]
    fn settings_round_trip_exact_text_and_reject_invalid_replacement() {
        let dir = Profile::new();
        assert_eq!(
            dir.rpc("settings.load", json!({}))["result"],
            json!({"contents":null})
        );
        let path = dir.0.join("settings.json");
        fs::write(&path, "{broken").unwrap();
        assert_eq!(
            dir.rpc("settings.load", json!({}))["result"]["contents"],
            "{broken"
        );
        let contents = "{\n  \"theme\": \"light\", \"label\": \"你好\"\n}";
        assert_eq!(
            dir.rpc("settings.save", json!({"contents":contents}))["result"]["ok"],
            true
        );
        for bad in ["[]", "invalid", "null"] {
            assert_eq!(
                dir.rpc("settings.save", json!({"contents":bad}))["error"]["code"],
                -32602
            );
        }
        assert_eq!(fs::read_to_string(path).unwrap(), contents);
        assert_eq!(
            dir.rpc("settings.load", json!({}))["result"]["contents"],
            contents
        );
        assert_eq!(fs::read_dir(&dir.0).unwrap().count(), 1);
    }

    #[test]
    fn failed_rename_cleans_the_temporary_file_and_does_not_echo_payloads() {
        let dir = Profile::new();
        fs::create_dir(dir.0.join("settings.json")).unwrap();
        let reply = dir.rpc(
            "settings.save",
            json!({"contents":r#"{"theme":"private-text"}"#}),
        );
        assert_eq!(reply["error"]["code"], -32002);
        assert!(!reply.to_string().contains("private-text"));
        assert!(dir.0.join("settings.json").is_dir());
        assert_eq!(fs::read_dir(&dir.0).unwrap().count(), 1);
    }

    #[test]
    fn logs_rotate_before_the_next_line_only_after_five_mib() {
        let dir = Profile::new();
        let log = dir.0.join("logs/main.log");
        let previous = dir.0.join("logs/main.log.1");
        assert_eq!(
            dir.rpc("logs.append", json!({"line":"起始\n"}))["result"]["size"],
            7
        );
        fs::write(&previous, "old").unwrap();
        fs::OpenOptions::new()
            .write(true)
            .open(&log)
            .unwrap()
            .set_len(MAX_LOG_BYTES)
            .unwrap();
        assert_eq!(append(&dir.0, "中\n").unwrap(), MAX_LOG_BYTES + 4);
        assert_eq!(fs::read_to_string(&previous).unwrap(), "old");
        assert_eq!(append(&dir.0, "after\n").unwrap(), 6);
        assert_eq!(fs::metadata(&previous).unwrap().len(), MAX_LOG_BYTES + 4);
        assert_eq!(fs::read_to_string(log).unwrap(), "after\n");
    }
}
