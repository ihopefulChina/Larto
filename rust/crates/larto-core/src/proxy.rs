//! Plan Chromium's fixed server rules without resolving hosts or contacting them.
use crate::settings::ProxySettings;
use serde::Serialize;
use std::net::IpAddr;
use url::Host;

#[derive(Debug, PartialEq, Serialize)]
#[serde(tag = "mode", rename_all = "snake_case")]
pub enum Plan {
    System,
    Direct,
    FixedServers {
        #[serde(rename = "proxyRules")]
        rules: String,
        #[serde(rename = "proxyBypassRules")]
        bypass: String,
    },
}

fn endpoint(text: &str, pattern: bool) -> bool {
    let host = if text.ends_with(']') {
        text
    } else if let Some((host, port)) = text.rsplit_once(':') {
        if !port.bytes().all(|c| c.is_ascii_digit()) || port.parse::<u16>().unwrap_or(0) == 0 {
            return false;
        }
        host
    } else {
        text
    };
    if host.is_empty()
        || host.contains(['\\', '/', '?', '#', '@', '%', '=', '<', '>', ',', ';', '|'])
        || host.contains(char::is_whitespace)
    {
        return false;
    }
    if pattern {
        Host::parse(&host.replace('*', "x")).is_ok()
    } else {
        !host.contains('*') && Host::parse(host).is_ok()
    }
}

fn server(text: &str) -> Option<String> {
    if text.eq_ignore_ascii_case("direct://") {
        return Some("direct://".into());
    }
    let text = text.strip_suffix('/').unwrap_or(text);
    let address = match text.split_once("://") {
        Some((scheme, address))
            if matches!(
                scheme.to_ascii_lowercase().as_str(),
                "http" | "https" | "socks" | "socks4" | "socks5"
            ) =>
        {
            address
        }
        Some(_) => return None,
        None => text,
    };
    endpoint(address, false).then(|| text.to_owned())
}

fn parts(text: &str, separator: char) -> impl Iterator<Item = &str> {
    text.split(separator)
        .map(str::trim)
        .filter(|v| !v.is_empty())
}

fn rules(text: &str) -> Option<String> {
    let groups: Vec<_> = parts(text, ';').collect();
    let mut result = Vec::new();
    for group in &groups {
        let (prefix, rest) = if let Some((key, value)) = group.split_once('=') {
            let key = key.trim().to_ascii_lowercase();
            if !matches!(key.as_str(), "http" | "https" | "ftp" | "socks") {
                return None;
            }
            (format!("{key}="), value)
        } else if groups.len() == 1 {
            (String::new(), *group)
        } else {
            return None;
        };
        let chain: Vec<_> = parts(rest, ',').map(server).collect::<Option<_>>()?;
        if chain.is_empty() {
            return None;
        }
        result.push(prefix + &chain.join(","));
    }
    (!result.is_empty()).then(|| result.join(";"))
}

fn bypass_rule(value: &str) -> bool {
    if value.eq_ignore_ascii_case("<local>") || value.eq_ignore_ascii_case("<-loopback>") {
        return true;
    }
    if let Some((scheme, address)) = value.split_once("://") {
        return scheme.starts_with(|c: char| c.is_ascii_alphabetic())
            && scheme
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"+._-".contains(&b))
            && endpoint(address, true);
    }
    if let Some((address, prefix)) = value.split_once('/') {
        let Ok(bits) = prefix.parse::<u8>() else {
            return false;
        };
        return prefix.bytes().all(|c| c.is_ascii_digit())
            && match address.parse::<IpAddr>() {
                Ok(IpAddr::V4(_)) => bits <= 32,
                Ok(IpAddr::V6(_)) => bits <= 128,
                Err(_) => false,
            };
    }
    endpoint(value, true)
}

pub fn normalize(proxy: &mut ProxySettings) -> Result<(), &'static str> {
    if !matches!(proxy.mode.as_str(), "system" | "none" | "manual") {
        return Err("invalid proxy mode");
    }
    if proxy
        .url
        .chars()
        .chain(proxy.bypass.chars())
        .any(|c| c.is_ascii_control() || c == '@')
    {
        return Err("invalid proxy settings");
    }
    proxy.url = if proxy.url.trim().is_empty() {
        if proxy.mode == "manual" {
            return Err("manual proxy address is required");
        }
        String::new()
    } else {
        rules(&proxy.url).ok_or("invalid proxy rules")?
    };
    let bypass: Vec<_> = proxy
        .bypass
        .split([',', ';'])
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .collect();
    if !bypass.iter().all(|v| bypass_rule(v)) {
        return Err("invalid proxy bypass rules");
    }
    proxy.bypass = bypass.join(",");
    Ok(())
}

pub fn plan(mut proxy: ProxySettings) -> Result<Plan, &'static str> {
    normalize(&mut proxy)?;
    Ok(match proxy.mode.as_str() {
        "none" => Plan::Direct,
        "manual" => Plan::FixedServers {
            rules: proxy.url,
            bypass: proxy.bypass,
        },
        _ => Plan::System,
    })
}

/// Try the saved policy first. Inactive manual fields must not turn system
/// mode into a second attempt at the same Chromium configuration.
pub fn startup(proxy: ProxySettings) -> Result<Vec<Plan>, &'static str> {
    let first = plan(proxy)?;
    if first == Plan::System {
        Ok(vec![first])
    } else {
        Ok(vec![first, Plan::System])
    }
}

/// Each observed route is represented by the first partition with the same
/// ordered proxy chain. No website, server name, port or PAC text crosses IPC.
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Observations {
    routes: [Option<u8>; 4],
}

#[derive(Debug, PartialEq, Serialize)]
pub struct Comparison {
    pub status: &'static str,
    pub groups: Vec<Vec<usize>>,
    pub missing: Vec<usize>,
}

impl Observations {
    pub fn compare(self) -> Option<Comparison> {
        let mut groups = Vec::new();
        let mut missing = Vec::new();
        for (index, route) in self.routes.iter().enumerate() {
            let Some(first) = route else {
                missing.push(index);
                continue;
            };
            let first = usize::from(*first);
            if first > index || self.routes[first] != *route {
                return None;
            }
            if first == index {
                groups.push(
                    self.routes
                        .iter()
                        .enumerate()
                        .filter_map(|(i, r)| (r == route).then_some(i))
                        .collect(),
                );
            }
        }
        let status = match groups.len() {
            0 => "unknown",
            1 if missing.is_empty() => "same",
            1 => "partial",
            _ => "different",
        };
        Some(Comparison {
            status,
            groups,
            missing,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn distinguishes_incomplete_checks_from_matching_or_conflicting_routes() {
        let compare = |routes| Observations { routes }.compare();
        assert_eq!(compare([Some(0); 4]).unwrap().status, "same");
        assert_eq!(compare([None; 4]).unwrap().status, "unknown");
        let partial = compare([None, Some(1), None, Some(1)]).unwrap();
        assert_eq!(partial.status, "partial");
        assert_eq!(partial.missing, [0, 2]);
        assert_eq!(partial.groups, [vec![1, 3]]);
        let split = compare([Some(0), Some(1), Some(0), None]).unwrap();
        assert_eq!(split.status, "different");
        assert_eq!(split.groups, [vec![0, 2], vec![1]]);
        assert_eq!(split.missing, [3]);
        assert!(compare([Some(4), None, None, None]).is_none());
        assert!(compare([None, Some(0), None, None]).is_none());
        assert!(compare([Some(0), Some(0), Some(1), None]).is_none());
    }

    fn manual(url: &str, bypass: &str) -> ProxySettings {
        ProxySettings {
            mode: "manual".into(),
            url: url.into(),
            bypass: bypass.into(),
        }
    }

    #[test]
    fn preserves_chains_and_ipv6() {
        assert_eq!(
            plan(manual(
                " http=127.0.0.1:8080, direct:// ; https = socks5://[::1]:1080/ ",
                " <local>,*.test:80; fefe:13::abc/33,10.0.0.0/8,<-loopback>"
            )),
            Ok(Plan::FixedServers {
                rules: "http=127.0.0.1:8080,direct://;https=socks5://[::1]:1080".into(),
                bypass: "<local>,*.test:80,fefe:13::abc/33,10.0.0.0/8,<-loopback>".into()
            })
        );
    }

    #[test]
    fn rejects_invalid_proxies_before_they_reach_chromium() {
        for value in [
            "",
            "http://",
            "http://user:pass@localhost",
            "foo:65536",
            "foo:0",
            "bad host",
            "https://foo/path",
            "foo?x=1",
            "http=foo;bar",
            "ftp://server",
            "socks=,",
            "socks5://[:::1]",
        ] {
            assert!(plan(manual(value, "")).is_err(), "{value}");
        }
        for value in [
            "10.0.0.0/33",
            "fefe::1/129",
            "<invalid>",
            "*.local:0",
            "http://example.test/path",
            "a b",
            "user@server",
        ] {
            assert!(plan(manual("localhost:7890", value)).is_err(), "{value}");
        }
    }
}
