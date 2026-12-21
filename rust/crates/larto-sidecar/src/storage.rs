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
    let dir = profile
        .filter(|dir| dir.is_absolute())
        .ok_or_else(|| DispatchError {
            code: -32001,
            message: "storage profile unavailable".into(),
        })?;
    let result = match method {
        "settings.load" if params.is_empty() => {
            load(dir).map(|contents| json!({ "contents": contents }))
        }
        "settings.save" if params.len() == 1 => {
            let contents = required_string(params, "contents")?;
            if !matches!(
                serde_json::from_str::<Value>(contents),
                Ok(Value::Object(_))
            ) {
                return Err(DispatchError::invalid_params(
                    "expected a settings JSON object",
                ));
            }
            save(dir, contents).map(|()| json!({ "ok": true }))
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
    result.map_err(|err| DispatchError {
        code: -32002,
        // No paths, settings or log payloads in diagnostics.
        message: format!("storage operation failed: {:?}", err.kind()),
    })
}

fn load(dir: &Path) -> io::Result<Option<String>> {
    match fs::read_to_string(dir.join("settings.json")) {
        Ok(contents) => Ok(Some(contents)),
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(err),
    }
}

fn save(dir: &Path, contents: &str) -> io::Result<()> {
    fs::create_dir_all(dir)?;
    let tmp = dir.join(format!("settings.json.{}.tmp", std::process::id()));
    let mut file = OpenOptions::new().write(true).create_new(true).open(&tmp)?;
    let result = file
        .write_all(contents.as_bytes())
        .and_then(|()| file.sync_all());
    drop(file);
    let result = result.and_then(|()| fs::rename(&tmp, dir.join("settings.json")));
    if result.is_err() {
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
