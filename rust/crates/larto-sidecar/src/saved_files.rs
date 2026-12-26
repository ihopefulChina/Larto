//! Metadata only. The host derives a scope from the active document and
//! account. No desktop selection, file contents or write operations here.
use super::{params_object, required_string, storage, DispatchError};
use serde::Serialize;
use serde_json::Value;
use std::{fs, io, path::Path, time::UNIX_EPOCH};

#[derive(Default, Serialize)]
struct Catalog {
    entries: Vec<Entry>,
    used: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    key: String,
    size: u64,
    modified_ns: String,
}

fn lower_hex(value: &str) -> bool {
    value
        .bytes()
        .all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f'))
}

// Match file-storage.ts. Other files (e.g. an incomplete .tmp) are not
// part of the virtual filesystem. Never join a decoded name onto a path.
fn valid_key(key: &str) -> bool {
    let Some(hex) = key.strip_suffix(".bin") else {
        return false;
    };
    if hex.is_empty() || hex.len() > 240 || hex.len() % 2 != 0 || !lower_hex(hex) {
        return false;
    }
    let bytes: Vec<u8> = (0..hex.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap())
        .collect();
    std::str::from_utf8(&bytes).is_ok_and(|name| {
        name != "."
            && name != ".."
            && !bytes
                .iter()
                .any(|b| b.is_ascii_control() || br#"\/:?*#%"#.contains(b))
    })
}

fn unsafe_link(info: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        // Includes junctions as well as symbolic links.
        info.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    info.is_symlink()
}

fn catalog(root: &Path, scope: &str) -> io::Result<Catalog> {
    let mut out = Catalog::default();
    let mut directory = root.to_owned();
    for component in ["h5-files", scope] {
        directory.push(component);
        match fs::symlink_metadata(&directory) {
            Ok(info) if info.is_dir() && !unsafe_link(&info) => {}
            Ok(_) => return Err(io::ErrorKind::InvalidInput.into()),
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(out),
            Err(e) => return Err(e),
        }
    }
    for item in fs::read_dir(directory)? {
        let file = item?;
        let Ok(key) = file.file_name().into_string() else {
            continue;
        };
        if !valid_key(&key) {
            continue;
        }
        // Bound one JSON line. If exceeded, the host reads the complete
        // directory locally instead of receiving a truncated listing.
        if out.entries.len() >= 8192 {
            return Err(io::ErrorKind::InvalidData.into());
        }
        let info = fs::symlink_metadata(file.path())?;
        if !info.is_file() || unsafe_link(&info) {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        // Windows link counts are checked by the host using lstat.
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            if info.nlink() != 1 {
                return Err(io::ErrorKind::InvalidInput.into());
            }
        }
        let modified = info
            .modified()?
            .duration_since(UNIX_EPOCH)
            .map_err(|_| io::ErrorKind::InvalidData)?;
        out.used = out
            .used
            .checked_add(info.len())
            .ok_or(io::ErrorKind::InvalidData)?;
        out.entries.push(Entry {
            key,
            size: info.len(),
            modified_ns: modified.as_nanos().to_string(),
        });
    }
    out.entries.sort_unstable_by(|a, b| a.key.cmp(&b.key));
    Ok(out)
}

pub(super) fn dispatch(
    method: &str,
    params: &Value,
    profile: Option<&Path>,
) -> Result<Value, DispatchError> {
    if method != "files.catalog" {
        return Err(DispatchError {
            code: -32601,
            message: "Method not found".into(),
        });
    }
    let params = params_object(params)?;
    let scope = required_string(params, "scope")?;
    if params.len() != 1 || scope.len() != 64 || !lower_hex(scope) {
        return Err(DispatchError::invalid_params("invalid scope"));
    }
    let catalog = catalog(storage::profile_dir(profile)?, scope).map_err(storage::storage_error)?;
    serde_json::to_value(catalog)
        .map_err(|_| storage::storage_error(io::ErrorKind::InvalidData.into()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn names_are_canonical_single_components() {
        for key in ["41.bin", "e4b8ad.bin", "612e747874.bin"] {
            assert!(valid_key(key));
        }
        for key in [
            "41.tmp", ".bin", "4.bin", "2e.bin", "2e2e.bin", "2f.bin", "5c.bin", "3a.bin",
            "0a.bin", "7f.bin", "ff.bin", "4A.bin", "01af.bin",
        ] {
            assert!(!valid_key(key), "{key}");
        }
        assert!(valid_key(&format!("{}.bin", "62".repeat(120))));
        assert!(!valid_key(&format!("{}.bin", "62".repeat(121))));
    }

    #[test]
    fn read_only_dispatch_requires_a_trusted_scope_and_profile() {
        let scope = "a".repeat(64);
        for value in [
            json!({}),
            json!({"scope":"../"}),
            json!({"scope":"A".repeat(64)}),
            json!({"scope":scope,"path":"/"}),
        ] {
            assert_eq!(
                dispatch("files.catalog", &value, None).unwrap_err().code,
                -32602
            );
        }
        let params = json!({"scope":scope});
        assert_eq!(
            dispatch("files.catalog", &params, None).unwrap_err().code,
            -32001
        );
        for name in [
            "files.remove",
            "account.load",
            "settings.load",
            "files.plan",
        ] {
            assert_eq!(dispatch(name, &params, None).unwrap_err().code, -32601);
        }
        let req =
            json!({"jsonrpc":"2.0","method":"files.catalog","params":params,"id":1}).to_string();
        for response in [
            crate::handle_line(&req),
            crate::handle_account_line_in(&req, None),
        ] {
            let reply: Value = serde_json::from_str(&response.unwrap().unwrap()).unwrap();
            assert_eq!(reply["error"]["code"], -32601);
        }
    }

    #[test]
    fn reports_metadata_only_and_rejects_linked_copies() {
        let root = std::env::temp_dir().join(format!(
            "larto-catalog-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let scope = "a".repeat(64);
        let dir = root.join("h5-files").join(&scope);
        assert!(catalog(&root, &scope).unwrap().entries.is_empty());
        assert!(!root.exists());
        fs::create_dir_all(&dir).unwrap();
        for key in ["61.bin", "41.bin", "65.tmp", "ff.bin"] {
            fs::write(dir.join(key), b"private").unwrap()
        }
        let data = catalog(&root, &scope).unwrap();
        assert_eq!(data.used, 14);
        assert_eq!(data.entries.len(), 2);
        assert_eq!(data.entries[0].key, "41.bin");
        assert!(!serde_json::to_string(&data).unwrap().contains("private"));
        fs::hard_link(dir.join("41.bin"), dir.join("42.bin")).unwrap();
        #[cfg(unix)]
        assert!(catalog(&root, &scope).is_err());
        fs::remove_file(dir.join("42.bin")).unwrap();
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&dir, root.join("h5-files").join("b".repeat(64))).unwrap();
            assert!(catalog(&root, &"b".repeat(64)).is_err());
            std::os::unix::fs::symlink(dir.join("41.bin"), dir.join("42.bin")).unwrap();
            assert!(catalog(&root, &scope).is_err());
        }
        fs::remove_dir_all(root).unwrap();
    }
}
