//! Saved shortcuts are independent of recently submitted URLs and the startup page.
use crate::settings::{MAX_URL_HISTORY, MAX_URL_LENGTH};
use crate::url::{ambiguous_address, inspect_address};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use url::Url;

const MAX_BOOKMARKS: usize = 10;
const MAX_NAME: usize = 48;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Bookmark {
    pub name: String,
    pub url: String,
}

fn key(value: &str) -> String {
    Url::parse(value)
        .map(|url| url.to_string())
        .unwrap_or_else(|_| value.to_owned())
}

fn unresolved(value: &str) -> bool {
    value.starts_with("//")
        || value
            .get(..6)
            .is_some_and(|s| s.eq_ignore_ascii_case("opdev:"))
        || (value
            .get(..10)
            .is_some_and(|s| s.eq_ignore_ascii_case("localhost:"))
            && value.as_bytes().get(10).is_some_and(u8::is_ascii_digit))
}

pub fn can_remember(value: &str) -> bool {
    if unresolved(value.trim()) || ambiguous_address(value.trim()) {
        return false;
    }
    Url::parse(value).map_or(true, |url| {
        url.username().is_empty() && url.password().is_none()
    })
}

// Match names only, without serializing the URL again. A normal business
// code is common, so treat it as OAuth only when paired with a state field
// in the same query or fragment, including hash-router query strings.
fn has_login_fields(raw: &str) -> bool {
    if !raw.contains('=') {
        return false;
    }
    raw.split('#').enumerate().any(|(index, section)| {
        let fields = match section.split_once('?') {
            Some((before, _))
                if index != 0
                    && !before.starts_with('/')
                    && !before.starts_with("!/")
                    && before.contains('=') =>
            {
                section
            }
            Some((_, fields)) => fields,
            None if index != 0 => section,
            None => return false,
        };
        let (mut code, mut state) = (false, false);
        for (name, value) in url::form_urlencoded::parse(fields.as_bytes()) {
            let name = name.to_ascii_lowercase().replace(['-', '_'], "");
            match name.as_str() {
                "state" => state = true,
                _ if value.is_empty() => continue,
                "code" => code = true,
                "token" | "accesstoken" | "refreshtoken" | "idtoken" | "appaccesstoken"
                | "tenantaccesstoken" | "useraccesstoken" | "authcode" | "authorizationcode"
                | "clientsecret" | "appsecret" | "apikey" | "session" | "sessionid"
                | "sessionlist" | "password" => return true,
                _ => {}
            }
        }
        code && state
    })
}

pub fn can_record_history(raw: &str) -> bool {
    can_remember(raw) && !has_login_fields(raw)
}

pub fn can_restore(raw: &str) -> bool {
    can_record_history(raw) && crate::url::guest_hash_mode(raw).is_none()
}

/// Recent addresses are newest first. Deduplicate before applying the limit
/// so an alternate spelling never evicts an unrelated page. Keep the submitted
/// text, including query and fragment, for navigation and editing.
pub fn normalize_history(history: &mut Vec<String>) {
    let mut seen = std::collections::BTreeSet::new();
    history.retain_mut(|raw| {
        if unresolved(raw) {
            let Ok(target) = inspect_address(raw) else {
                return false;
            };
            *raw = target;
        }
        seen.len() < MAX_URL_HISTORY
            && !raw.is_empty()
            && raw.encode_utf16().count() <= MAX_URL_LENGTH
            && can_record_history(raw)
            && seen.insert(key(raw))
    });
}

fn valid_bookmark(item: &Bookmark) -> bool {
    !item.name.trim().is_empty()
        && item.name.encode_utf16().count() <= MAX_NAME
        && !item.name.chars().any(|c| c.is_ascii_control())
        && item.url.encode_utf16().count() <= MAX_URL_LENGTH
        && !item.url.chars().any(|c| c.is_ascii_control())
        && item.url.trim() == item.url
        && item.url.split_once("://").is_some_and(|(scheme, _)| {
            scheme.eq_ignore_ascii_case("http") || scheme.eq_ignore_ascii_case("https")
        })
        && can_remember(&item.url)
        && Url::parse(&item.url).is_ok_and(|url| matches!(url.scheme(), "http" | "https"))
}

pub fn normalize(input: Value) -> Vec<Bookmark> {
    let mut output: Vec<Bookmark> = vec![];
    let Value::Array(rows) = input else {
        return output;
    };
    for row in rows {
        let Ok(item) = serde_json::from_value::<Bookmark>(row) else {
            continue;
        };
        if valid_bookmark(&item) && !output.iter().any(|b| key(&b.url) == key(&item.url)) {
            output.push(item);
            if output.len() == MAX_BOOKMARKS {
                break;
            }
        }
    }
    output
}

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Edit {
    Save {
        bookmarks: Vec<Bookmark>,
        url: String,
        name: String,
        previous: Option<String>,
    },
    Unpin {
        bookmarks: Vec<Bookmark>,
        url: String,
    },
    Remove {
        url_history: Vec<String>,
        last_url: String,
        url: String,
    },
}

pub fn edit(request: Edit) -> Result<Value, &'static str> {
    if let Edit::Save { bookmarks, .. } | Edit::Unpin { bookmarks, .. } = &request {
        if bookmarks.len() > MAX_BOOKMARKS || !bookmarks.iter().all(valid_bookmark) {
            return Err("invalid bookmarks");
        }
    }
    match request {
        Edit::Remove {
            mut url_history,
            mut last_url,
            url,
        } => {
            if url.is_empty()
                || url.encode_utf16().count() > MAX_URL_LENGTH
                || url_history.len() > MAX_URL_HISTORY
                || !can_remember(&url)
                || !can_restore(&last_url)
                || url_history.iter().any(|item| !can_record_history(item))
            {
                return Err("invalid address");
            }
            let target = key(&url);
            url_history.retain(|h| key(h) != target);
            if key(&last_url) == target {
                last_url.clear();
            }
            Ok(json!({"urlHistory":url_history,"lastUrl":last_url}))
        }
        Edit::Unpin { mut bookmarks, url } => {
            let position = bookmarks
                .iter()
                .position(|b| b.url == url)
                .ok_or("missing bookmark")?;
            bookmarks.remove(position);
            Ok(json!({"bookmarks":bookmarks}))
        }
        Edit::Save {
            mut bookmarks,
            url,
            name,
            previous,
        } => {
            let item = Bookmark {
                url,
                name: name.trim().to_owned(),
            };
            if !valid_bookmark(&item) {
                return Err("invalid bookmark");
            }
            let target = key(&item.url);
            if bookmarks
                .iter()
                .any(|b| Some(&b.url) != previous.as_ref() && key(&b.url) == target)
            {
                return Err("duplicate bookmark");
            }
            if let Some(previous) = previous {
                let slot = bookmarks
                    .iter_mut()
                    .find(|b| b.url == previous)
                    .ok_or("missing bookmark")?;
                *slot = item;
            } else {
                if bookmarks.len() >= MAX_BOOKMARKS {
                    return Err("bookmark limit reached");
                }
                bookmarks.insert(0, item);
            }
            Ok(json!({"bookmarks":bookmarks}))
        }
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn one_shot_login_values_never_become_recent_or_restart_targets() {
        let base = "https://example.test/web";
        for suffix in [
            "?code=one&state=two",
            "#/tab?state=&page=1&CODE=one",
            "#/detail#ACCESS%5fToken=private",
            "?sessionId=&sessionId=again",
            "#auth-code=one",
            "#access_token=abc?next",
            "#/orders;id=42?access_token=private",
            "#!/orders;id=42?code=sample&state=x",
            "?%63lient_secret=private",
            "?x=a+b#refreshToken=one",
        ] {
            let url = format!("{base}{suffix}");
            assert!(!super::can_record_history(&url));
            assert!(!super::can_restore(&url));
        }
        for suffix in [
            "?code=SKU",
            "?state=pending",
            "?token=",
            "#/route?filter=token",
            "?code=A#state=B",
        ] {
            assert!(super::can_restore(&format!("{base}{suffix}")));
        }
        for suffix in ["#mode=account", "#mode=debug", "#mode=debug&x=1"] {
            let url = format!("{base}{suffix}");
            assert!(super::can_record_history(&url));
            assert!(!super::can_restore(&url));
        }
    }

    #[test]
    fn old_mcp_targets_are_selectable_but_do_not_reopen_implicitly() {
        let mut history = vec![
            "http:///orders".to_string(),
            "opdev://open?url=http://user:pass@localhost/".to_string(),
            "opdev://open?url=http://localhost:3000/orders".to_string(),
            "localhost:3000/orders".to_string(),
            "localhost:4555/home".to_string(),
        ];
        for raw in &history {
            assert!(!super::can_remember(raw));
        }
        super::normalize_history(&mut history);
        assert_eq!(
            history,
            ["http://localhost:3000/orders", "http://localhost:4555/home"]
        );
    }

    use super::*;

    #[test]
    fn history_counts_distinct_addresses_and_keeps_the_newest_spelling() {
        let mut history = vec![
            "https://DEV.test:443".to_owned(),
            "https://dev.test/".to_owned(),
            "https://user:private@dev.test/".to_owned(),
            "🍎".repeat(1025),
            String::new(),
            "http://dev.test/".to_owned(),
            "https://dev.test/?".to_owned(),
            "https://dev.test/#".to_owned(),
            "https://dev.test/?id=a+b".to_owned(),
            "https://dev.test/?id=a%20b".to_owned(),
        ];
        history.extend((0..12).map(|i| format!("https://dev.test/{i}")));
        normalize_history(&mut history);
        assert_eq!(history.len(), MAX_URL_HISTORY);
        assert_eq!(history[0], "https://DEV.test:443");
        assert_eq!(history[9], "https://dev.test/3");
    }

    #[test]
    fn drops_invalid_and_duplicate_shortcuts_without_losing_valid_entries() {
        let kept = normalize(json!([
         {"url":"https://dev.test","name":"开发"},null,
         {"url":"https://dev.test/","name":"duplicate"},
         {"url":"https://test@other.test","name":"private"},
         {"url":"file:///tmp/foo","name":"file"},
         {"url":"https:missing-slashes.test","name":"bad syntax"},
         {"url":"https://other.test/path?a=b#tab","name":"test"}
        ]));
        assert_eq!(kept.len(), 2);
        assert_eq!(kept[0].name, "开发");
        assert_eq!(kept[1].url, "https://other.test/path?a=b#tab");
    }

    #[test]
    fn removing_a_recent_only_clears_the_corresponding_launch_address() {
        let remove = |start: &str| {
            edit(Edit::Remove {
                url_history: vec![
                    "http://localhost:3100".into(),
                    "http://localhost:3100/".into(),
                    "http://localhost:3100/#b".into(),
                ],
                last_url: start.into(),
                url: "http://localhost:3100/".into(),
            })
            .unwrap()
        };
        assert_eq!(remove("http://localhost:3100")["lastUrl"], "");
        assert_eq!(
            remove("http://localhost:3100/#b"),
            json!({"urlHistory":["http://localhost:3100/#b"],"lastUrl":"http://localhost:3100/#b"})
        );
    }
}
