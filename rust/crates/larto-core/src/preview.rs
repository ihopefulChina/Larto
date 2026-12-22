use std::net::Ipv4Addr;

use serde::{Deserialize, Serialize};
use url::form_urlencoded;

use crate::url::local_preview_url;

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

#[cfg(test)]
mod tests {
    use super::*;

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
