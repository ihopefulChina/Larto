use std::net::Ipv4Addr;

use base64::{engine::general_purpose::STANDARD, Engine};
use rxing::qrcode::{common::ErrorCorrectionLevel, encoder::qrcode_encoder};
use serde::{Deserialize, Serialize};
use url::form_urlencoded;

mod qr_mask;

use crate::url::local_preview_url;

/// The host supplies only the first two IPv4 octets and a virtual-interface hint.
/// Preserve system order within each class. This is not a connectivity check.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Ord, PartialOrd, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum LanKind {
    Private,
    Other,
    Virtual,
    LinkLocal,
}

pub fn lan_plan(rows: &[(u16, bool)]) -> Vec<(usize, LanKind)> {
    let mut choices: Vec<_> = rows
        .iter()
        .enumerate()
        .filter_map(|(i, &(prefix, virtual_adapter))| {
            let [a, b] = prefix.to_be_bytes();
            if matches!(a, 0 | 127 | 224..=255) {
                return None;
            }
            let ip = Ipv4Addr::new(a, b, 0, 0);
            let kind = if ip.is_link_local() {
                LanKind::LinkLocal
            } else if virtual_adapter {
                LanKind::Virtual
            } else if ip.is_private() {
                LanKind::Private
            } else {
                LanKind::Other
            };
            Some((i, kind))
        })
        .collect();
    choices.sort_by_key(|row| row.1);
    choices
}

/// A failed PUT is never replayed. Only a status or a closed set of local
/// observations is needed here, never an account, URL or service response.
#[derive(Deserialize)]
#[serde(untagged)]
pub enum PcIssue {
    Http(u16),
    Cause(PcCause),
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PcCause {
    Rejected,
    ProxySetup,
    Offline,
    Dns,
    Proxy,
    Timeout,
    Certificate,
    Connection,
    Blocked,
    Unknown,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PcFeedback {
    reason: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    hint: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    http_status: Option<u16>,
}

pub fn pc_failure(input: PcIssue) -> Option<PcFeedback> {
    use PcCause::*;
    let mut result = PcFeedback {
        reason: "unconfirmed",
        hint: None,
        http_status: None,
    };
    match input {
        PcIssue::Http(status @ 400..=599) => {
            result.http_status = Some(status);
            if status < 500 && status != 408 {
                result.reason = "rejected";
            }
            result.hint = match status {
                401 => Some("account"),
                403 => Some("forbidden"),
                407 => Some("proxy"),
                408 => Some("timeout"),
                429 => Some("rateLimit"),
                500.. => Some("server"),
                _ => None,
            };
        }
        PcIssue::Http(_) => return None,
        PcIssue::Cause(issue) => {
            if matches!(issue, Rejected | ProxySetup) {
                result.reason = "rejected";
            }
            result.hint = match issue {
                ProxySetup => Some("proxySetup"),
                Offline => Some("offline"),
                Dns => Some("dns"),
                Proxy => Some("proxy"),
                Timeout => Some("timeout"),
                Certificate => Some("certificate"),
                Connection => Some("connection"),
                Blocked => Some("blocked"),
                Unknown | Rejected => None,
            };
        }
    }
    Some(result)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MobileRequest {
    pub url: String,
    pub app_id: Option<String>,
    #[serde(default)]
    pub use_lan_ip: bool,
    pub lan_ip: Option<Ipv4Addr>,
}

#[derive(Serialize)]
pub struct MobilePreview {
    pub schema: String,
    pub warnings: Vec<&'static str>,
}

pub fn mobile(request: MobileRequest) -> MobilePreview {
    // Only serialize a parsed URL after substitution. Even harmless normalization
    // would change the deep link for an untouched page.
    let mut url = request.url;
    let mut warnings = Vec::new();
    if let Some(mut target) = local_preview_url(&url) {
        match (request.use_lan_ip, request.lan_ip) {
            (false, _) => warnings.push(
                "localhost is not reachable from a phone; enable \"Replace localhost with LAN IP\"",
            ),
            (true, Some(ip)) if target.set_ip_host(ip.into()).is_ok() => url = target.into(),
            (true, _) => warnings.push("no LAN IPv4 address found; phone cannot reach localhost"),
        }
    }
    let mut params = form_urlencoded::Serializer::new(String::new());
    params.append_pair("isDev", "1").append_pair("url", &url);
    if let Some(id) = request.app_id.filter(|id| !id.is_empty()) {
        params.append_pair("app_id", &id);
    }
    MobilePreview {
        schema: format!("lark://client/web?{}", params.finish()),
        warnings,
    }
}

/// A bounded, row-major QR symbol, without image metadata or a quiet zone.
/// The host checks the symbol against the exact URL before drawing any pixels.
#[derive(Serialize)]
pub struct Symbol {
    size: u32,
    mask: i32,
    modules: String,
}

pub fn qr(schema: &str) -> Option<Symbol> {
    // URLSearchParams produces ASCII. Version 40-M fits 2331 byte-mode
    // characters. Longer mixed-mode links can still use the host segmenter.
    if schema.len() > 2331
        || !schema.is_ascii()
        || !schema.starts_with("lark://client/web?isDev=1&url=")
    {
        return None;
    }
    let default = qrcode_encoder::encode(schema, ErrorCorrectionLevel::M).ok()?;
    let code = qr_mask::choose(schema, default);
    let matrix = code.getMatrix().as_ref()?;
    Some(Symbol {
        size: matrix.getWidth(),
        mask: code.getMaskPattern(),
        modules: STANDARD.encode(matrix.getArray().concat()),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lan_plan_prefers_private_networks_without_hiding_virtual_or_link_local_choices() {
        use LanKind::*;
        let rows = [
            (0xa9fe, false),
            (0xac10, true),
            (0xc000, false),
            (0xc0a8, false),
            (0xac0f, false),
            (0xac10, false),
            (0xac1f, false),
            (0xac20, false),
            (0x0aff, false),
            (0x7fff, false),
            (0x00ff, true),
            (0xe000, false),
            (0xffff, false),
            (0xa9fe, true),
        ];
        assert_eq!(
            lan_plan(&rows),
            vec![
                (3, Private),
                (5, Private),
                (6, Private),
                (8, Private),
                (2, Other),
                (4, Other),
                (7, Other),
                (1, Virtual),
                (0, LinkLocal),
                (13, LinkLocal)
            ]
        );
        assert!(lan_plan(&[]).is_empty());
    }

    #[test]
    fn dense_preview_encodes_a_bounded_symbol_without_truncating_the_link() {
        let prefix = "lark://client/web?isDev=1&url=https%3A%2F%2Fexample.org%2F";
        let mut schema = format!("{prefix}{}", "a".repeat(2331 - prefix.len()));
        let max = qr(&schema).unwrap();
        assert_eq!(max.size, 177);
        assert!((0..8).contains(&max.mask));
        let cells = STANDARD.decode(max.modules).unwrap();
        assert_eq!(cells.len(), 177 * 177);
        assert!(cells.iter().all(|cell| *cell <= 1));
        schema.push('x');
        assert!(qr(&schema).is_none());
        assert!(qr("https://example.org").is_none());
        assert!(qr(&format!("{prefix}中文")).is_none());
    }

    fn request(url: &str) -> MobileRequest {
        MobileRequest {
            url: url.into(),
            app_id: None,
            use_lan_ip: true,
            lan_ip: Some(Ipv4Addr::new(192, 0, 2, 10)),
        }
    }

    #[test]
    fn mobile_preview_changes_only_the_host_then_form_encodes_the_deep_link() {
        let result = mobile(MobileRequest {
            app_id: Some("a +&".into()),
            ..request("HTTP://u:p@[::1]:8787/a b?q=中+~%2F#尾")
        });
        assert!(result.warnings.is_empty());
        assert_eq!(
            result.schema,
            concat!(
                "lark://client/web?isDev=1&url=http%3A%2F%2Fu%3Ap%40192.0.2.10%3A8787",
                "%2Fa%2520b%3Fq%3D%25E4%25B8%25AD%2B%7E%252F%23%25E5%25B0%25BE&app_id=a+%2B%26"
            )
        );
    }

    #[test]
    fn mobile_preview_preserves_input_without_substitution() {
        for url in [
            "HTTPS://Example.org:443?x=localhost",
            "http://localhost..",
            "file://localhost/a",
            "bad url",
        ] {
            let result = mobile(MobileRequest {
                app_id: Some(String::new()),
                ..request(url)
            });
            assert!(result.warnings.is_empty());
            let pairs = form_urlencoded::parse(result.schema.split_once('?').unwrap().1.as_bytes());
            assert!(pairs.eq([("isDev".into(), "1".into()), ("url".into(), url.into())]));
        }
    }

    #[test]
    fn mobile_preview_distinguishes_disabled_from_missing_ipv4() {
        let url = "HTTP://LOCALHOST:80";
        let disabled = mobile(MobileRequest {
            use_lan_ip: false,
            ..request(url)
        });
        let missing = mobile(MobileRequest {
            lan_ip: None,
            ..request(url)
        });
        assert_eq!(
            disabled.schema,
            "lark://client/web?isDev=1&url=HTTP%3A%2F%2FLOCALHOST%3A80"
        );
        assert_eq!(missing.schema, disabled.schema);
        assert_eq!(
            disabled.warnings,
            ["localhost is not reachable from a phone; enable \"Replace localhost with LAN IP\""]
        );
        assert_eq!(
            missing.warnings,
            ["no LAN IPv4 address found; phone cannot reach localhost"]
        );
    }
}
