use url::{Host, Url};

use crate::settings::MAX_URL_LENGTH;

const FEISHU_DEFAULT_PAGE: &str =
    "https://sf1-cdn-tos.huoshanstatic.com/obj/larkdeveloper/opdev/staticPage/h5_zh_CN.html";
const LARK_DEFAULT_PAGE: &str =
    "https://sf1-cdn-tos.huoshanstatic.com/obj/larkdeveloper/opdev/staticPage/h5_lark_en_US.html";

pub fn normalize_url(input: &str) -> Option<String> {
    let trimmed: String = input.trim().chars().take(MAX_URL_LENGTH).collect();
    if trimmed.is_empty() {
        return None;
    }
    let has_scheme = trimmed
        .find("://")
        .map(|index| {
            index > 0
                && trimmed[..index]
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.'))
        })
        .unwrap_or(false);
    let special = ["about:", "data:", "blob:", "file:"]
        .iter()
        .any(|prefix| trimmed.to_ascii_lowercase().starts_with(prefix));
    let candidate = if has_scheme || special {
        trimmed
    } else {
        format!("http://{trimmed}")
            .chars()
            .take(MAX_URL_LENGTH)
            .collect()
    };
    let parsed = Url::parse(&candidate).ok()?;
    if matches!(parsed.scheme(), "http" | "https") && parsed.host_str().is_none() {
        return None;
    }
    Some(candidate)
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
        Host::Ipv6(ip) => ip.is_loopback() || ip.is_unspecified(),
    };
    local.then_some(url)
}

pub fn is_default_page(raw: &str) -> bool {
    let Ok(url) = Url::parse(raw) else {
        return false;
    };
    let origin_path = format!(
        "{}://{}{}",
        url.scheme(),
        url.host_str().unwrap_or(""),
        url.path()
    );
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

pub fn parse_opdev_deep_link(raw: &str) -> Option<String> {
    if !raw.starts_with("opdev://") {
        return None;
    }
    let parsed = Url::parse(raw).ok()?;
    if parsed.host_str() == Some("open") {
        let target = Url::parse(
            parsed
                .query_pairs()
                .find(|(key, _)| key == "url")?
                .1
                .as_ref(),
        )
        .ok()?;
        return matches!(target.scheme(), "http" | "https").then(|| target.to_string());
    }
    parsed.host_str()?;
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return None;
    }
    let target = format!("https://{}", &parsed[url::Position::BeforeHost..]);
    Url::parse(&target).ok().map(|url| url.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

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
