use serde::Serialize;
use url::{Host, ParseError, Url};

use crate::settings::MAX_URL_LENGTH;

const FEISHU_DEFAULT_PAGE: &str =
    "https://sf1-cdn-tos.huoshanstatic.com/obj/larkdeveloper/opdev/staticPage/h5_zh_CN.html";
const LARK_DEFAULT_PAGE: &str =
    "https://sf1-cdn-tos.huoshanstatic.com/obj/larkdeveloper/opdev/staticPage/h5_lark_en_US.html";

fn limit_url(input: &str) -> &str {
    let mut units = 0;
    for (index, ch) in input.char_indices() {
        units += ch.len_utf16();
        if units > MAX_URL_LENGTH {
            return &input[..index];
        }
    }
    input
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum AddressError {
    Empty,
    TooLong,
    InvalidPort,
    RelativePath,
    InvalidUrl,
}

// Preserve the truncating contract for legacy consumers. Interactive submissions
// must never navigate to only the first part of a signed or routed URL.
pub fn normalize_url(input: &str) -> Option<String> {
    parse_address(input, true).ok()
}

pub fn inspect_address(input: &str) -> Result<String, AddressError> {
    parse_address(input, false)
}

pub(crate) fn ambiguous_address(raw: &str) -> bool {
    if raw.chars().any(|ch| ch.is_ascii_control()) || raw.starts_with('\\') {
        return true;
    }
    if raw.starts_with('/') {
        return !raw
            .strip_prefix("//")
            .is_some_and(|host| !host.is_empty() && !host.starts_with(['/', '\\']));
    }
    if matches!(raw.split(['/', '\\', '?', '#']).next(), Some("." | "..")) {
        return true;
    }
    for prefix in ["http", "https", "opdev"] {
        let Some(head) = raw.get(..prefix.len()) else {
            continue;
        };
        if !head.eq_ignore_ascii_case(prefix) {
            continue;
        }
        let rest = &raw[prefix.len()..];
        if rest.starts_with(['/', '\\']) || (rest.starts_with(':') && !rest.starts_with("://")) {
            return true;
        }
        if prefix != "opdev"
            && rest
                .strip_prefix("://")
                .is_some_and(|host| host.starts_with(['/', '\\']))
        {
            return true;
        }
    }
    false
}

fn parse_address(input: &str, truncate: bool) -> Result<String, AddressError> {
    // JS trim includes BOM but excludes NEXT LINE. The toolbar limit counts UTF-16
    // code units, and a cut through a surrogate pair must not corrupt settings JSON.
    let input =
        input.trim_matches(|ch: char| ch == '\u{feff}' || (ch.is_whitespace() && ch != '\u{85}'));
    let trimmed = limit_url(input);
    if !truncate && input.len() != trimmed.len() {
        return Err(AddressError::TooLong);
    }
    if trimmed.is_empty() {
        return Err(AddressError::Empty);
    }
    if !truncate {
        if ((trimmed.starts_with('/') && !trimmed.starts_with("//"))
            || trimmed.starts_with("./")
            || trimmed.starts_with("../"))
            && !trimmed.contains('\\')
            && !trimmed.chars().any(|c| c.is_ascii_control())
        {
            return Err(AddressError::RelativePath);
        }
        if ambiguous_address(trimmed) {
            return Err(AddressError::InvalidUrl);
        }
        if trimmed
            .get(..8)
            .is_some_and(|head| head.eq_ignore_ascii_case("opdev://"))
        {
            let target = parse_opdev_deep_link(trimmed).ok_or(AddressError::InvalidUrl)?;
            let url = Url::parse(&target).map_err(|_| AddressError::InvalidUrl)?;
            if !url.username().is_empty()
                || url.password().is_some()
                || !matches!(url.scheme(), "http" | "https")
            {
                return Err(AddressError::InvalidUrl);
            }
            if limit_url(&target).len() != target.len() {
                return Err(AddressError::TooLong);
            }
            return Ok(target);
        }
    }
    let has_scheme = trimmed
        .find("://")
        .map(|index| {
            index > 0
                && trimmed.as_bytes()[0].is_ascii_alphabetic()
                && trimmed[..index]
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.'))
        })
        .unwrap_or(false);
    let special = ["about:", "data:", "blob:", "file:"].iter().any(|prefix| {
        trimmed
            .get(..prefix.len())
            .is_some_and(|start| start.eq_ignore_ascii_case(prefix))
    });
    let candidate = if has_scheme || special {
        trimmed.to_owned()
    } else {
        let full = if !truncate && trimmed.starts_with("//") {
            format!("http:{trimmed}")
        } else {
            format!("http://{trimmed}")
        };
        let limited = limit_url(&full);
        if !truncate && full.len() != limited.len() {
            return Err(AddressError::TooLong);
        }
        limited.to_owned()
    };
    let parsed = Url::parse(&candidate).map_err(|error| match error {
        ParseError::InvalidPort => AddressError::InvalidPort,
        _ => AddressError::InvalidUrl,
    })?;
    if matches!(parsed.scheme(), "http" | "https") && parsed.host_str().is_none() {
        return Err(AddressError::InvalidUrl);
    }
    Ok(candidate)
}

pub fn is_local_preview_url(raw: &str) -> bool {
    local_preview_url(raw).is_some()
}

pub(crate) fn local_preview_url(raw: &str) -> Option<Url> {
    let url = Url::parse(raw).ok()?;
    if !matches!(url.scheme(), "http" | "https") {
        return None;
    }
    let local = match url.host()? {
        Host::Domain(host) => {
            let host = host.strip_suffix('.').unwrap_or(host);
            host == "localhost" || host.ends_with(".localhost")
        }
        Host::Ipv4(ip) => ip.is_loopback() || ip.is_unspecified(),
        Host::Ipv6(ip) => {
            ip.is_loopback()
                || ip.is_unspecified()
                || ip
                    .to_ipv4_mapped()
                    .is_some_and(|v4| v4.is_loopback() || v4.is_unspecified())
        }
    };
    local.then_some(url)
}

pub fn is_default_page(raw: &str) -> bool {
    let Ok(url) = Url::parse(raw) else {
        return false;
    };
    let origin_path = format!("{}{}", url.origin().ascii_serialization(), url.path());
    origin_path == FEISHU_DEFAULT_PAGE || origin_path == LARK_DEFAULT_PAGE
}

pub fn display_url(raw: &str) -> String {
    if raw.is_empty() || raw == "about:blank" || is_default_page(raw) {
        String::new()
    } else {
        raw.into()
    }
}

pub fn guest_hash_mode(raw: &str) -> Option<&'static str> {
    let fragment = Url::parse(raw).ok()?.fragment()?.to_owned();
    if fragment == "mode=account" {
        Some("account")
    } else if fragment == "mode=debug" || fragment.starts_with("mode=debug&") {
        Some("debug")
    } else {
        None
    }
}

/// Like decodeURIComponent, invalid escapes or UTF-8 invalidate the whole link.
/// A literal '+' in a path must not turn into a space.
fn decode_component(input: &str) -> Option<String> {
    let mut bytes = input.bytes();
    let mut decoded = Vec::with_capacity(input.len());
    while let Some(byte) = bytes.next() {
        if byte == b'%' {
            let high = (bytes.next()? as char).to_digit(16)?;
            let low = (bytes.next()? as char).to_digit(16)?;
            decoded.push((high * 16 + low) as u8);
        } else {
            decoded.push(byte);
        }
    }
    String::from_utf8(decoded).ok()
}

pub fn parse_opdev_deep_link(raw: &str) -> Option<String> {
    if !raw.starts_with("opdev://") {
        return None;
    }
    let parsed = Url::parse(raw).ok()?;
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return None;
    }
    if parsed.host_str() == Some("open") {
        let raw = parsed.query_pairs().find(|(key, _)| key == "url")?.1;
        if ambiguous_address(&raw)
            || !raw.split_once("://").is_some_and(|(scheme, _)| {
                scheme.eq_ignore_ascii_case("http") || scheme.eq_ignore_ascii_case("https")
            })
        {
            return None;
        }
        let target = Url::parse(&raw).ok()?;
        return matches!(target.scheme(), "http" | "https").then(|| target.to_string());
    }
    let path = &parsed[url::Position::BeforeHost..url::Position::AfterPath];
    let decoded = decode_component(path.trim_start_matches('/'))?;
    if decoded.to_ascii_lowercase().starts_with("https://")
        || decoded.to_ascii_lowercase().starts_with("http://")
    {
        if ambiguous_address(&decoded) {
            return None;
        }
        return Url::parse(&decoded).ok().map(|url| url.to_string());
    }
    parsed.host_str()?;
    let target = format!("https://{}", &parsed[url::Position::BeforeHost..]);
    Url::parse(&target).ok().map(|url| url.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_path_must_not_turn_into_a_host() {
        for raw in ["/api/orders", "../orders", "./foo"] {
            assert_eq!(inspect_address(raw), Err(AddressError::RelativePath));
        }
        for raw in [
            r"\server",
            "https/example.org",
            "HTTP:///example.org",
            "https://\\example.org",
            "opdev:/localhost",
            "opdev://open?url=https:/example.org",
            "opdev://open?url=https:///example.org",
        ] {
            assert_eq!(inspect_address(raw), Err(AddressError::InvalidUrl), "{raw}");
        }
        for (raw, expected) in [
            ("//localhost:5173/path", "http://localhost:5173/path"),
            ("localhost:3000//orders", "http://localhost:3000//orders"),
            ("//[::1]:3000/x", "http://[::1]:3000/x"),
            ("file:///tmp/test", "file:///tmp/test"),
            (
                "opdev:///https%3A%2F%2Fexample.org%2Fx",
                "https://example.org/x",
            ),
        ] {
            assert_eq!(inspect_address(raw).as_deref(), Ok(expected));
        }
    }

    #[test]
    fn only_navigate_to_the_resolved_web_target() {
        for raw in [
            "https:/localhost:5173/demo",
            "HTTP//localhost:5173",
            r"https:\\localhost",
            "opdev://open?url=file:///private",
            "opdev://user@open?url=http://localhost/",
            "opdev://open?url=https://user:pass@example.org/",
        ] {
            assert_eq!(inspect_address(raw), Err(AddressError::InvalidUrl));
        }
        assert_eq!(
            inspect_address(
                "opdev://open?url=http%3A%2F%2Flocalhost%3A5173%2Fdemo%3Fx%3Da%2Bb%23id"
            ),
            Ok("http://localhost:5173/demo?x=a+b#id".into())
        );
        assert_eq!(
            inspect_address(&format!(
                "opdev://open?url=http://localhost/{}",
                "书".repeat(300)
            )),
            Err(AddressError::TooLong)
        );
    }

    #[test]
    fn address_submission_reports_the_problem_without_rewriting_the_target() {
        assert_eq!(inspect_address("  \u{feff} "), Err(AddressError::Empty));
        assert_eq!(inspect_address("bad host"), Err(AddressError::InvalidUrl));
        for bad in [
            "localhost:99x0/x",
            "https://[::1]:65536/",
            "http://localhost:-1",
        ] {
            assert_eq!(inspect_address(bad), Err(AddressError::InvalidPort));
        }
        let exact = format!("localhost/{}?", "🍎".repeat(1015));
        assert_eq!(inspect_address(&exact), Ok(format!("http://{exact}")));
        for raw in [format!("{exact}a"), format!("http://{exact}🍎")] {
            assert_eq!(inspect_address(&raw), Err(AddressError::TooLong));
        }
        assert_eq!(
            inspect_address(" [::1]:3000/x?a=1+2#片段 "),
            Ok("http://[::1]:3000/x?a=1+2#片段".into())
        );
    }

    #[test]
    fn address_bar_matches_utf16_and_js_whitespace_rules() {
        let long = format!("\u{feff}localhost/{}", "🍎".repeat(1100));
        let url = normalize_url(&long).unwrap();
        assert!(url.starts_with("http://localhost/"));
        assert_eq!(url.encode_utf16().count(), 2047);
        assert!(url.ends_with('🍎'));
        assert!(!is_default_page(
            &FEISHU_DEFAULT_PAGE.replace(".com/", ".com:8080/")
        ));
        assert!(is_default_page(
            &FEISHU_DEFAULT_PAGE.replace(".com/", ".com:443/")
        ));
    }

    #[test]
    fn rejects_credentials_before_unwrapping_opdev() {
        for link in [
            "opdev://user@open?url=http://localhost/",
            "opdev://:pass@open?url=https://example.org/",
            "opdev://user:pass@example.org/path",
        ] {
            assert!(parse_opdev_deep_link(link).is_none());
        }
    }

    #[test]
    fn opdev_encoded_paths_require_valid_escapes_and_utf8() {
        assert_eq!(
            parse_opdev_deep_link("opdev:///https%3A%2F%2Fexample.org%2Fa+b").as_deref(),
            Some("https://example.org/a+b")
        );
        for path in ["%", "%2", "%zz", "%ff"] {
            assert!(parse_opdev_deep_link(&format!("opdev://example.org/{path}")).is_none());
        }
    }

    #[test]
    fn normalizes_localhost_without_confusing_a_port_for_a_scheme() {
        assert_eq!(
            normalize_url(" localhost:5173 ").as_deref(),
            Some("http://localhost:5173")
        );
        assert_eq!(
            normalize_url("https://example.com/a").as_deref(),
            Some("https://example.com/a")
        );
        assert!(normalize_url("   ").is_none());
    }

    #[test]
    fn recognizes_preview_hosts_and_hidden_default_pages() {
        assert!(is_local_preview_url("http://127.0.0.1:3000"));
        assert!(is_local_preview_url("http://foo.localhost/x"));
        assert!(is_local_preview_url("https://SUB.LOCALHOST.:443"));
        assert!(is_local_preview_url("http://127.1"));
        assert!(!is_local_preview_url("http://localhost.."));
        assert!(!is_local_preview_url("file://localhost/x"));
        assert!(is_local_preview_url("http://[::1]:5173/"));
        assert!(is_local_preview_url("http://[::]/"));
        for host in [
            "::ffff:127.0.0.1",
            "::FFFF:7f00:1",
            "::ffff:127.255.255.255",
            "::ffff:0:0",
        ] {
            assert!(is_local_preview_url(&format!("http://[{host}]:5173/")));
        }
        for host in [
            "::ffff:128.0.0.1",
            "::ffff:0:1",
            "::ffff:192.168.0.2",
            "2001:db8::1",
        ] {
            assert!(!is_local_preview_url(&format!("http://[{host}]/")));
        }
        assert!(!is_local_preview_url("https://127.example.com"));
        assert!(is_default_page(FEISHU_DEFAULT_PAGE));
        assert_eq!(display_url(FEISHU_DEFAULT_PAGE), "");
    }

    #[test]
    fn handles_guest_modes_and_opdev_links() {
        assert_eq!(
            guest_hash_mode("https://example.com/#mode=debug&x=1"),
            Some("debug")
        );
        assert_eq!(
            parse_opdev_deep_link("opdev://open?url=https%3A%2F%2Fexample.com%2Fa").as_deref(),
            Some("https://example.com/a")
        );
        assert!(parse_opdev_deep_link("opdev://open?url=file%3A%2F%2Fsecret").is_none());
        assert_eq!(
            parse_opdev_deep_link("opdev://localhost:5173/path?a=1#b").as_deref(),
            Some("https://localhost:5173/path?a=1#b")
        );
        assert!(parse_opdev_deep_link("opdev://user@localhost/path").is_none());
    }
}
