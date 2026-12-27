//! Analyze one immutable batch, without addresses, headers or request bodies.
use serde::{Deserialize, Serialize};

pub mod compare;
pub mod origins;
pub mod selection;
pub mod timing;

/// Simulator profiles use decimal kbit/s. Chromium consumes bytes per second
/// and uses -1 to release the bandwidth cap. No page or system network input.
#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Conditions {
    offline: bool,
    latency: u32,
    download_throughput: i32,
    upload_throughput: i32,
    #[serde(skip_serializing_if = "Option::is_none")]
    connection_type: Option<&'static str>,
}

/// Limits apply only to the selected guest. Zero Kbps means no cap on that
/// direction. Connection identity is independent of throughput and latency.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CustomProfile {
    profile: String,
    download_kbps: u32,
    upload_kbps: u32,
    latency_ms: u32,
}

impl CustomProfile {
    pub fn conditions(self) -> Option<Conditions> {
        let connection = match self.profile.as_str() {
            "normal" => "wifi",
            "4g" => "cellular4g",
            "3g" => "cellular3g",
            _ => return None,
        };
        if self.latency_ms > 60_000
            || self.download_kbps > 1_000_000
            || self.upload_kbps > 1_000_000
            || self.latency_ms == 0 && self.download_kbps == 0 && self.upload_kbps == 0
        {
            return None;
        }
        let rate = |kbps: u32| if kbps == 0 { -1 } else { kbps as i32 * 125 };
        Some(Conditions {
            offline: false,
            connection_type: Some(connection),
            latency: self.latency_ms,
            download_throughput: rate(self.download_kbps),
            upload_throughput: rate(self.upload_kbps),
        })
    }
}

/// Editor defaults, in the units displayed to developers. Normal traffic
/// is unlimited until the user explicitly applies the editable Wi-Fi sample.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LimitPreset {
    download_kbps: u32,
    upload_kbps: u32,
    latency_ms: u32,
}

pub fn limit_presets() -> std::collections::BTreeMap<&'static str, LimitPreset> {
    let preset = |download_kbps, upload_kbps, latency_ms| LimitPreset {
        download_kbps,
        upload_kbps,
        latency_ms,
    };
    [
        ("normal", preset(2000, 256, 120)),
        ("4g", preset(4000, 2000, 100)),
        ("3g", preset(400, 200, 400)),
    ]
    .into()
}

pub fn profiles() -> std::collections::BTreeMap<&'static str, Conditions> {
    let normal = Conditions {
        offline: false,
        latency: 0,
        download_throughput: -1,
        upload_throughput: -1,
        connection_type: None,
    };
    let presets = limit_presets();
    let mobile = |connection, preset: &LimitPreset| Conditions {
        latency: preset.latency_ms,
        download_throughput: preset.download_kbps as i32 * 125,
        upload_throughput: preset.upload_kbps as i32 * 125,
        connection_type: Some(connection),
        offline: false,
    };
    [
        ("4g", mobile("cellular4g", &presets["4g"])),
        ("3g", mobile("cellular3g", &presets["3g"])),
        (
            "offline",
            Conditions {
                offline: true,
                connection_type: Some("none"),
                ..normal
            },
        ),
        ("normal", normal),
    ]
    .into()
}

/// Derive the web SDK view from the same traffic presets as Chromium.
/// Cellular means Wi-Fi can be on without a connection. Offline simulates
/// switching it off. No interface names, addresses or guest data are required.
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Connectivity {
    network_type: &'static str,
    pc_type: &'static str,
    is_connected: bool,
    wifi: &'static str,
}

pub fn connectivity() -> std::collections::BTreeMap<&'static str, Connectivity> {
    profiles()
        .into_iter()
        .map(|(key, traffic)| {
            let (network_type, wifi) = if traffic.offline {
                ("none", "off")
            } else if traffic.connection_type.is_some() {
                (key, "disconnected")
            } else {
                ("wifi", "connected")
            };
            (
                key,
                Connectivity {
                    network_type,
                    pc_type: if traffic.offline { "none" } else { "connected" },
                    is_connected: !traffic.offline,
                    wifi,
                },
            )
        })
        .collect()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Snapshot {
    #[serde(default)]
    include_clock: bool,
    now_ms: u64,
    observations: Vec<Observation>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Observation {
    // First retained member of this navigation in this snapshot, not a document ID.
    navigation_from: Option<usize>,
    // Index within this batch, never a browser request ID or a destination.
    redirect_from: Option<usize>,
    // First row with the same method, origin and complete path. No URL is sent.
    series_from: Option<usize>,
    #[serde(default)]
    simulated_offline: bool,
    start_ms: u64,
    sent_ms: Option<u64>,
    response_ms: Option<u64>,
    end_ms: Option<u64>,
    status: Option<u16>,
    error: Option<String>,
    redirect: bool,
    cached: bool,
}

#[derive(Deserialize, Serialize, PartialEq, Debug, Clone, Copy)]
#[serde(rename_all = "lowercase")]
enum State {
    Pending,
    Cancelled,
    Failed,
    Redirect,
    Complete,
}

#[derive(Serialize, PartialEq, Debug, Clone, Copy)]
#[serde(rename_all = "camelCase")]
enum Issue {
    Dns,
    Proxy,
    Offline,
    SimulatedOffline,
    Timeout,
    Certificate,
    Connection,
    Blocked,
    RestrictedPort,
    RedirectLimit,
    Transport,
    Authentication,
    Forbidden,
    Missing,
    RateLimit,
    Server,
    Request,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
struct Row {
    #[serde(skip_serializing_if = "Option::is_none")]
    overlap: Option<Overlap>,
    offset_ms: u64,
    duration_ms: u64,
    slow: bool,
    state: State,
    issue: Option<Issue>,
    #[serde(skip_serializing_if = "Option::is_none")]
    phases: Option<Phases>,
}

/// Durations between Electron webRequest events, not estimates of server CPU time.
/// A missing response is distinct from receiving a body in less than 1 ms.
#[derive(Serialize, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
struct Phases {
    prepare_ms: u64,
    wait_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    receive_ms: Option<u64>,
}

#[derive(Serialize, Debug, Default)]
struct Summary {
    total: usize,
    pending: usize,
    failed: usize,
    slow: usize,
    cached: usize,
}

/// All retained requests share one clock. A half-open interval [start,end)
/// avoids treating two consecutive requests as concurrent. Equal endpoints
/// (including sub-millisecond requests) are visible but add no busy time.
#[derive(Serialize, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
struct Timeline {
    span_ms: u64,
    busy_ms: u64,
    peak: usize,
}

// Keep just the intervals. A long request can cover hundreds of tied peaks;
// repeating its index in every interval would make the report quadratic.
#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
struct PeakWindow {
    offset_ms: u64,
    duration_ms: u64,
}

#[derive(Serialize, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
struct Overlap {
    count: usize,
    shared_ms: u64,
}

#[derive(Default)]
struct Boundary {
    starts: usize,
    ends: usize,
    started_before: usize,
    ended_through: usize,
    shared_ms: u64,
}

// Both a complete log and a filtered selection keep offsets on the same clock.
fn sweep(
    intervals: impl Iterator<Item = (u64, u64)>,
) -> (
    Timeline,
    Vec<PeakWindow>,
    std::collections::BTreeMap<u64, Boundary>,
) {
    let mut peaks = Vec::new();
    let mut result = Timeline::default();
    let mut changes = std::collections::BTreeMap::<u64, Boundary>::new();
    let mut first = u64::MAX;
    for (offset, duration) in intervals {
        let end = offset + duration;
        first = first.min(offset);
        result.span_ms = result.span_ms.max(end);
        if duration != 0 {
            changes.entry(offset).or_default().starts += 1;
            changes.entry(end).or_default().ends += 1;
        }
    }
    let (mut started, mut ended, mut previous, mut shared) = (0usize, 0usize, 0, 0);
    for (&time, edge) in &mut changes {
        // Even a simultaneous handoff splits peaks when membership changes.
        let active = started - ended;
        if active > 1 {
            shared += time - previous;
        }
        if active > 0 {
            result.busy_ms += time - previous;
            if active > result.peak {
                result.peak = active;
                peaks.clear();
            }
            if result.peak > 1 && active == result.peak {
                peaks.push(PeakWindow {
                    offset_ms: previous,
                    duration_ms: time - previous,
                });
            }
        }
        edge.shared_ms = shared;
        edge.started_before = started;
        started += edge.starts;
        ended += edge.ends;
        edge.ended_through = ended;
        previous = time;
    }
    result.span_ms = result.span_ms.saturating_sub(first);
    (result, peaks, changes)
}

fn timeline(rows: &mut [Row]) -> (Timeline, Vec<PeakWindow>) {
    let (result, peaks, changes) = sweep(rows.iter().map(|row| (row.offset_ms, row.duration_ms)));
    // Count every positive span starting before our end, excluding our own
    // span and all spans ending at or before our start. Shared time is the
    // union of intervals with >= 2 active requests, never a sum of pairs.
    for row in rows {
        if row.duration_ms == 0 {
            continue;
        }
        let start = &changes[&row.offset_ms];
        let end = &changes[&(row.offset_ms + row.duration_ms)];
        let count = end.started_before - start.ended_through - 1;
        row.overlap = (count > 0).then_some(Overlap {
            count,
            shared_ms: end.shared_ms - start.shared_ms,
        });
    }
    (result, peaks)
}

#[derive(Serialize, Debug)]
pub struct Analysis {
    #[serde(skip_serializing_if = "Option::is_none")]
    clock: Option<LiveClock>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    navigations: Vec<Navigation>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    series: Vec<PathSeries>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    peaks: Vec<PeakWindow>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    chains: Vec<RedirectChain>,
    timeline: Timeline,
    summary: Summary,
    rows: Vec<Row>,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct PathSeries {
    members: Vec<usize>,
    failed: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    first_failure: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    longest: Option<usize>,
}

// References must point directly to the first observed member. Request order
// breaks ties at equal start times and equal durations. Active and cancelled
// requests are visible, but cannot win a comparison of finished durations.
fn path_series(observations: &[Observation], rows: &[Row]) -> Option<Vec<PathSeries>> {
    let mut groups = std::collections::BTreeMap::<usize, Vec<usize>>::new();
    for (i, obs) in observations.iter().enumerate() {
        if let Some(first) = obs.series_from {
            if first >= i || observations[first].series_from.is_some() {
                return None;
            }
            groups.entry(first).or_insert_with(|| vec![first]).push(i);
        }
    }
    let mut result = Vec::with_capacity(groups.len());
    for mut members in groups.into_values() {
        members.sort_unstable_by_key(|&i| (rows[i].offset_ms, i));
        let mut first_failure = None;
        let mut failed = 0;
        let mut longest: Option<usize> = None;
        for &index in &members {
            let row = &rows[index];
            if row.state == State::Failed {
                failed += 1;
                first_failure.get_or_insert(index);
            }
            if !matches!(row.state, State::Pending | State::Cancelled)
                && longest.is_none_or(|old| row.duration_ms > rows[old].duration_ms)
            {
                longest = Some(index);
            }
        }
        result.push(PathSeries {
            members,
            failed,
            first_failure,
            longest,
        });
    }
    Some(result)
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct RedirectChain {
    members: Vec<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    span_ms: Option<u64>,
}

// Independent redirects can interleave. A redirect may have only one direct
// successor. Refuse forward references, branches and non-redirect predecessors.
fn redirect_chains(observations: &[Observation], now_ms: u64) -> Option<Vec<RedirectChain>> {
    let mut chains = Vec::<RedirectChain>::new();
    let mut owners = vec![None; observations.len()];
    for (index, row) in observations.iter().enumerate() {
        let Some(previous) = row.redirect_from else {
            continue;
        };
        if previous >= index {
            return None;
        }
        let parent = &observations[previous];
        if !parent.redirect || parent.error.is_some() {
            return None;
        }
        let end = parent.end_ms?;
        let owner = owners[previous].unwrap_or_else(|| {
            chains.push(RedirectChain {
                members: vec![previous],
                span_ms: end.checked_sub(parent.start_ms),
            });
            let owner = chains.len() - 1;
            owners[previous] = Some(owner);
            owner
        });
        let chain = &mut chains[owner];
        if chain.members.last() != Some(&previous) {
            return None;
        }
        let finish = row.end_ms.unwrap_or(now_ms);
        // A reversed wall clock must not hide the chain or invent a duration.
        chain.span_ms = chain.span_ms.and_then(|_| {
            if row.start_ms < end || finish < row.start_ms {
                return None;
            }
            finish.checked_sub(observations[chain.members[0]].start_ms)
        });
        chain.members.push(index);
        owners[index] = Some(owner);
    }
    Some(chains)
}

fn network_issue(code: &str) -> Issue {
    match code {
        "ERR_UNSAFE_PORT" => Issue::RestrictedPort,
        "ERR_TOO_MANY_REDIRECTS" => Issue::RedirectLimit,
        "ERR_NAME_NOT_RESOLVED" | "ERR_NAME_RESOLUTION_FAILED" => Issue::Dns,
        "ERR_INTERNET_DISCONNECTED" => Issue::Offline,
        "ERR_PROXY_CONNECTION_FAILED"
        | "ERR_TUNNEL_CONNECTION_FAILED"
        | "ERR_NO_SUPPORTED_PROXIES"
        | "ERR_PROXY_AUTH_REQUESTED"
        | "ERR_UNEXPECTED_PROXY_AUTH"
        | "ERR_SOCKS_CONNECTION_FAILED"
        | "ERR_SOCKS_CONNECTION_HOST_UNREACHABLE"
        | "ERR_MANDATORY_PROXY_CONFIGURATION_FAILED" => Issue::Proxy,
        "ERR_TIMED_OUT" | "ERR_CONNECTION_TIMED_OUT" => Issue::Timeout,
        "ERR_EMPTY_RESPONSE" | "ERR_ADDRESS_UNREACHABLE" => Issue::Connection,
        name if name.starts_with("ERR_CERT_") || name.starts_with("ERR_SSL_") => Issue::Certificate,
        name if name.starts_with("ERR_CONNECTION_") => Issue::Connection,
        name if name.starts_with("ERR_BLOCKED_") => Issue::Blocked,
        _ => Issue::Transport,
    }
}

impl Observation {
    fn phases(&self, now_ms: u64) -> Option<Phases> {
        // Chromium can report a send even when it serves the entire request from disk.
        if self.cached {
            return None;
        }
        let sent = self.sent_ms?;
        let end = self.end_ms.unwrap_or(now_ms);
        let (wait_until, receive_ms) = match self.response_ms {
            Some(first) => (first, Some(end.checked_sub(first)?)),
            // Redirects and transport failures can terminate before a response event.
            None if self.end_ms.is_none() || self.redirect || self.error.is_some() => (end, None),
            None => return None,
        };
        Some(Phases {
            prepare_ms: sent.checked_sub(self.start_ms)?,
            wait_ms: wait_until.checked_sub(sent)?,
            receive_ms,
        })
    }

    fn classify(&self) -> (State, Option<Issue>) {
        if self.end_ms.is_none() {
            return (State::Pending, None);
        }
        if let Some(code) = &self.error {
            if code == "ERR_ABORTED" {
                return (State::Cancelled, None);
            }
            if code == "ERR_INTERNET_DISCONNECTED" && self.simulated_offline {
                return (State::Failed, Some(Issue::SimulatedOffline));
            }
            return (State::Failed, Some(network_issue(code)));
        }
        if self.redirect {
            return (State::Redirect, None);
        }
        let issue = match self.status {
            Some(401) => Issue::Authentication,
            Some(403) => Issue::Forbidden,
            Some(404) => Issue::Missing,
            Some(407) => Issue::Proxy,
            Some(429) => Issue::RateLimit,
            Some(500..) => Issue::Server,
            Some(400..) => Issue::Request,
            Some(_) => return (State::Complete, None),
            None => Issue::Transport,
        };
        (State::Failed, Some(issue))
    }
}

#[derive(Serialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
struct Navigation {
    members: Vec<usize>,
    failed: usize,
    pending: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    first_failure: Option<usize>,
}

// A redirect can finish after the next top-level request begins. Group by
// the original observation, never by response time, wall clock or path.
fn navigation_groups(observations: &[Observation], rows: &[Row]) -> Option<Vec<Navigation>> {
    let mut groups = std::collections::BTreeMap::<usize, Navigation>::new();
    for (i, observation) in observations.iter().enumerate() {
        if let Some(previous) = observation.redirect_from {
            if observations.get(previous)?.navigation_from != observation.navigation_from {
                return None;
            }
        }
        let Some(first) = observation.navigation_from else {
            continue;
        };
        if first > i || observations[first].navigation_from != Some(first) {
            return None;
        }
        let group = groups.entry(first).or_default();
        group.members.push(i);
        match rows[i].state {
            State::Failed => {
                group.failed += 1;
                group.first_failure.get_or_insert(i);
            }
            State::Pending => group.pending += 1,
            _ => {}
        }
    }
    Some(groups.into_values().collect())
}

/// Once every real event precedes the sample, the open intervals share
/// a single moving end. A new webRequest event invalidates the entire plan.
#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct LiveClock {
    at_ms: u64,
    pending: Vec<usize>,
    chain_rows: Vec<usize>,
    extend_peak: bool,
}

impl Snapshot {
    fn clock(&self, chains: &[RedirectChain], peak: usize) -> Option<LiveClock> {
        if !self.include_clock || self.now_ms > (1 << 53) - 1 {
            return None;
        }
        let mut pending = Vec::new();
        for (i, row) in self.observations.iter().enumerate() {
            if row.start_ms >= self.now_ms
                || [row.sent_ms, row.response_ms, row.end_ms]
                    .into_iter()
                    .flatten()
                    .any(|t| t >= self.now_ms)
            {
                return None;
            }
            if row.end_ms.is_none() {
                pending.push(i);
            }
        }
        if pending.is_empty() {
            return None;
        }
        // The UI displays the same chain duration on every hop.
        let chain_rows = chains
            .iter()
            .filter(|c| {
                c.span_ms.is_some()
                    && c.members
                        .last()
                        .is_some_and(|&i| self.observations[i].end_ms.is_none())
            })
            .flat_map(|c| c.members.iter().copied())
            .collect();
        Some(LiveClock {
            at_ms: self.now_ms,
            extend_peak: pending.len() > 1 && pending.len() == peak,
            pending,
            chain_rows,
        })
    }

    pub fn analyze(self) -> Option<Analysis> {
        if self.observations.len() > 300 {
            return None;
        }
        let chains = redirect_chains(&self.observations, self.now_ms)?;
        let first = self
            .observations
            .iter()
            .map(|r| r.start_ms)
            .min()
            .unwrap_or(0);
        let mut summary = Summary::default();
        let mut rows = Vec::with_capacity(self.observations.len());
        for obs in &self.observations {
            let duration_ms = obs
                .end_ms
                .unwrap_or(self.now_ms)
                .saturating_sub(obs.start_ms);
            let (state, issue) = obs.classify();
            let slow = duration_ms >= 1000 && state != State::Cancelled;
            summary.total += 1;
            summary.failed += usize::from(state == State::Failed);
            summary.pending += usize::from(state == State::Pending);
            summary.slow += usize::from(slow);
            summary.cached += usize::from(obs.cached);
            rows.push(Row {
                overlap: None,
                phases: obs.phases(self.now_ms),
                offset_ms: obs.start_ms - first,
                duration_ms,
                slow,
                state,
                issue,
            });
        }
        let (timeline, peaks) = timeline(&mut rows);
        Some(Analysis {
            clock: self.clock(&chains, timeline.peak),
            navigations: navigation_groups(&self.observations, &rows)?,
            series: path_series(&self.observations, &rows)?,
            chains,
            timeline,
            peaks,
            summary,
            rows,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn limit_presets_round_trip_through_custom_conditions_without_limiting_normal() {
        let active = profiles();
        let presets = limit_presets();
        assert_eq!(presets.len(), 3);
        assert!(!presets.contains_key("offline"));
        for (profile, preset) in presets {
            let custom = CustomProfile {
                profile: profile.to_owned(),
                download_kbps: preset.download_kbps,
                upload_kbps: preset.upload_kbps,
                latency_ms: preset.latency_ms,
            }
            .conditions()
            .unwrap();
            if profile == "normal" {
                assert_eq!(custom.download_throughput, 250000);
                assert_eq!(custom.upload_throughput, 32000);
                assert_eq!(custom.latency, 120);
                assert_eq!(active[profile].download_throughput, -1);
                assert_eq!(active[profile].upload_throughput, -1);
                assert_eq!(active[profile].latency, 0);
            } else {
                assert_eq!(active[profile], custom);
            }
        }
    }

    #[test]
    fn only_an_explicit_chromium_port_rejection_suggests_changing_ports() {
        let mut r = timed_request();
        r.status = None;
        for (code, expected) in [
            ("ERR_UNSAFE_PORT", Issue::RestrictedPort),
            ("ERR_UNSAFE_REDIRECT", Issue::Transport),
            ("ERR_BLOCKED_BY_CLIENT", Issue::Blocked),
            ("ERR_CONNECTION_REFUSED", Issue::Connection),
        ] {
            r.error = Some(code.into());
            assert_eq!(r.classify(), (State::Failed, Some(expected)));
        }
    }

    #[test]
    fn proxy_failures_are_distinct_from_origin_and_certificate_errors() {
        let mut r = timed_request();
        r.status = Some(407);
        assert_eq!(r.classify(), (State::Failed, Some(Issue::Proxy)));
        for code in [
            "ERR_PROXY_CONNECTION_FAILED",
            "ERR_NO_SUPPORTED_PROXIES",
            "ERR_TUNNEL_CONNECTION_FAILED",
            "ERR_SOCKS_CONNECTION_FAILED",
            "ERR_MANDATORY_PROXY_CONFIGURATION_FAILED",
            "ERR_PROXY_AUTH_REQUESTED",
            "ERR_UNEXPECTED_PROXY_AUTH",
            "ERR_SOCKS_CONNECTION_HOST_UNREACHABLE",
        ] {
            r.error = Some(code.into());
            assert_eq!(r.classify(), (State::Failed, Some(Issue::Proxy)));
        }
        r.error = Some("ERR_CERT_DATE_INVALID".into());
        assert_eq!(r.classify(), (State::Failed, Some(Issue::Certificate)));
        r.error = Some("ERR_CONNECTION_REFUSED".into());
        assert_eq!(r.classify(), (State::Failed, Some(Issue::Connection)));
    }

    #[test]
    fn only_advance_past_the_last_real_event() {
        let sample = |now_ms, include_clock| {
            Snapshot {
                include_clock,
                now_ms,
                observations: vec![
                    Observation {
                        start_ms: 1,
                        end_ms: Some(3),
                        sent_ms: None,
                        response_ms: None,
                        redirect: true,
                        status: Some(302),
                        ..timed_request()
                    },
                    Observation {
                        start_ms: 5,
                        sent_ms: Some(8),
                        response_ms: None,
                        end_ms: None,
                        status: None,
                        ..timed_request()
                    },
                    Observation {
                        start_ms: 4,
                        sent_ms: Some(6),
                        response_ms: Some(9),
                        end_ms: None,
                        status: None,
                        redirect_from: Some(0),
                        ..timed_request()
                    },
                ],
            }
            .analyze()
            .unwrap()
            .clock
        };
        assert_eq!(sample(2000, false), None);
        assert_eq!(sample(9, true), None);
        assert_eq!(sample(3, true), None);
        assert_eq!(sample(u64::MAX, true), None);
        assert_eq!(
            sample(10, true),
            Some(LiveClock {
                at_ms: 10,
                pending: vec![1, 2],
                chain_rows: vec![0, 2],
                extend_peak: true
            })
        );
    }

    #[test]
    fn path_comparisons_are_ordered_and_ignore_unfinished_durations() {
        let sample = |from, start, end, status, error: Option<&str>| Observation {
            series_from: from,
            start_ms: start,
            end_ms: end,
            status: Some(status),
            error: error.map(String::from),
            ..timed_request()
        };
        let batch = Snapshot {
            include_clock: false,
            now_ms: 5000,
            observations: vec![
                sample(None, 15, Some(35), 503, None),
                sample(None, 1, None, 200, None),
                sample(Some(1), 20, Some(1020), 200, Some("ERR_ABORTED")),
                sample(Some(0), 10, Some(30), 200, None),
                sample(Some(0), 15, Some(20), 500, None),
            ],
        };
        assert_eq!(
            batch.analyze().unwrap().series,
            vec![
                PathSeries {
                    members: vec![3, 0, 4],
                    failed: 2,
                    first_failure: Some(0),
                    longest: Some(3)
                },
                PathSeries {
                    members: vec![1, 2],
                    failed: 0,
                    first_failure: None,
                    longest: None
                },
            ]
        );
    }

    #[test]
    fn invalid_path_references_are_rejected() {
        for (second, third) in [(1, 0), (7, 0), (0, 1)] {
            let batch = Snapshot {
                include_clock: false,
                now_ms: 2000,
                observations: vec![
                    timed_request(),
                    Observation {
                        series_from: Some(second),
                        ..timed_request()
                    },
                    Observation {
                        series_from: Some(third),
                        ..timed_request()
                    },
                ],
            };
            assert!(batch.analyze().is_none());
        }
    }

    #[test]
    fn navigation_groups_keep_late_redirects_and_unassigned_rows_separate() {
        let mut redirect = timed_request();
        redirect.redirect = true;
        redirect.navigation_from = Some(1);
        redirect.status = Some(302);
        let snapshot = Snapshot {
            include_clock: false,
            now_ms: 1300,
            observations: vec![
                timed_request(),
                redirect,
                Observation {
                    navigation_from: Some(2),
                    end_ms: None,
                    ..timed_request()
                },
                Observation {
                    navigation_from: Some(1),
                    redirect_from: Some(1),
                    ..timed_request()
                },
                Observation {
                    navigation_from: Some(2),
                    error: Some("ERR_ABORTED".into()),
                    ..timed_request()
                },
            ],
        };
        let report = snapshot.analyze().unwrap();
        assert_eq!(report.navigations.len(), 2);
        let first = &report.navigations[0];
        assert_eq!(first.members, vec![1, 3]);
        assert_eq!(first.first_failure, Some(3));
        assert_eq!((first.failed, first.pending), (1, 0));
        let second = &report.navigations[1];
        assert_eq!(second.members, vec![2, 4]);
        assert_eq!((second.failed, second.pending), (0, 1));
        assert_eq!(second.first_failure, None);
    }

    #[test]
    fn rejects_inconsistent_navigation_indexes_and_cross_group_redirects() {
        let member = |from| Observation {
            navigation_from: Some(from),
            ..timed_request()
        };
        for observations in [
            vec![member(1), member(1)],
            vec![timed_request(), member(0)],
            vec![member(0), member(0), member(1)],
            vec![
                Observation {
                    redirect: true,
                    ..member(0)
                },
                Observation {
                    redirect_from: Some(0),
                    ..member(1)
                },
            ],
        ] {
            assert!(Snapshot {
                include_clock: false,
                now_ms: 1400,
                observations
            }
            .analyze()
            .is_none())
        }
    }

    fn timed_request() -> Observation {
        Observation {
            navigation_from: None,
            redirect_from: None,
            series_from: None,
            start_ms: 10,
            sent_ms: Some(15),
            response_ms: Some(1115),
            end_ms: Some(1215),
            status: Some(503),
            simulated_offline: false,
            redirect: false,
            cached: false,
            error: None,
        }
    }

    #[test]
    fn chains_keep_interleaved_hops_and_time_between_requests() {
        let hop = |from, start, end, redirect| Observation {
            redirect_from: from,
            series_from: None,
            start_ms: start,
            end_ms: end,
            redirect,
            ..timed_request()
        };
        let mut input = vec![
            hop(None, 10, Some(12), true),
            hop(None, 11, Some(16), true),
            hop(Some(0), 15, Some(18), true),
            hop(Some(1), 19, None, false),
            hop(Some(2), 25, Some(31), false),
        ];
        assert_eq!(
            redirect_chains(&input, 32).unwrap(),
            vec![
                RedirectChain {
                    members: vec![0, 2, 4],
                    span_ms: Some(21)
                },
                RedirectChain {
                    members: vec![1, 3],
                    span_ms: Some(21)
                },
            ]
        );
        input[2].start_ms = 11;
        assert_eq!(redirect_chains(&input, 32).unwrap()[0].span_ms, None);
        for invalid in [0, 3, 4, usize::MAX] {
            input[4].redirect_from = Some(invalid);
            assert!(redirect_chains(&input, 32).is_none());
        }
    }

    #[test]
    fn phases_preserve_a_shared_clock_and_distinguish_live_wait_from_empty_receive() {
        let mut request = timed_request();
        let expected = |wait_ms, receive_ms| {
            Some(Phases {
                prepare_ms: 5,
                wait_ms,
                receive_ms,
            })
        };
        assert_eq!(request.phases(2000), expected(1100, Some(100)));
        request.end_ms = None;
        assert_eq!(request.phases(1150), expected(1100, Some(35)));
        assert_eq!(request.phases(1115), expected(1100, Some(0)));
        request.response_ms = None;
        assert_eq!(request.phases(1115), expected(1100, None));
        request.end_ms = Some(110);
        assert!(request.phases(1115).is_none());
        request.redirect = true;
        assert_eq!(request.phases(1115), expected(95, None));
        request.redirect = false;
        request.error = Some("ERR_ABORTED".into());
        assert_eq!(request.phases(1115), expected(95, None));
    }

    #[test]
    fn phases_drop_unreliable_boundaries_without_losing_total_duration() {
        let result = Snapshot {
            include_clock: false,
            now_ms: 1600,
            observations: vec![
                Observation {
                    cached: true,
                    ..timed_request()
                },
                Observation {
                    sent_ms: None,
                    ..timed_request()
                },
                Observation {
                    sent_ms: Some(9),
                    ..timed_request()
                },
                Observation {
                    response_ms: Some(14),
                    ..timed_request()
                },
                Observation {
                    response_ms: Some(1216),
                    ..timed_request()
                },
                Observation {
                    response_ms: None,
                    ..timed_request()
                },
            ],
        }
        .analyze()
        .unwrap();
        for row in result.rows {
            assert!(row.phases.is_none());
            assert_eq!(row.duration_ms, 1205);
            assert!(row.slow);
        }
    }

    #[test]
    fn timeline_merges_overlaps_without_counting_idle_time_or_touching_edges() {
        let sample = |start_ms, end_ms| Observation {
            navigation_from: None,
            redirect_from: None,
            series_from: None,
            sent_ms: None,
            response_ms: None,
            start_ms,
            end_ms,
            status: Some(200),
            simulated_offline: false,
            redirect: false,
            cached: false,
            error: None,
        };
        let result = Snapshot {
            include_clock: false,
            now_ms: 900,
            observations: vec![
                sample(800, None),
                sample(100, Some(500)),
                sample(200, Some(400)),
                sample(500, Some(600)),
                sample(200, Some(200)),
                sample(350, Some(310)),
            ],
        }
        .analyze()
        .unwrap();
        assert_eq!(
            result.timeline,
            Timeline {
                span_ms: 800,
                busy_ms: 600,
                peak: 2
            }
        );
        assert_eq!(
            result.rows.iter().map(|r| r.offset_ms).collect::<Vec<_>>(),
            [700, 0, 100, 400, 100, 250]
        );
        assert_eq!(timeline(&mut []), (Timeline::default(), vec![]));
        assert_eq!(
            result.peaks,
            vec![PeakWindow {
                offset_ms: 100,
                duration_ms: 200
            }]
        );
        let batch = Snapshot {
            include_clock: false,
            now_ms: u64::MAX,
            observations: (0..300).map(|_| sample(0, None)).collect(),
        }
        .analyze()
        .unwrap();
        assert_eq!(
            batch.peaks,
            vec![PeakWindow {
                offset_ms: 0,
                duration_ms: u64::MAX
            }]
        );
        assert!(batch.rows.iter().all(|r| r.overlap
            == Some(Overlap {
                count: 299,
                shared_ms: u64::MAX
            })));
        assert_eq!(
            batch.timeline,
            Timeline {
                span_ms: u64::MAX,
                busy_ms: u64::MAX,
                peak: 300
            }
        );
    }

    #[test]
    fn overlap_summaries_handle_partial_intersections_handoffs_and_pending_requests() {
        let span = |start_ms, end_ms| Observation {
            start_ms,
            end_ms,
            sent_ms: None,
            response_ms: None,
            ..timed_request()
        };
        let result = Snapshot {
            include_clock: false,
            now_ms: 40,
            observations: vec![
                span(8, Some(30)),
                span(2, Some(10)),
                span(9, Some(12)),
                span(12, Some(14)),
                span(21, None),
                span(15, Some(15)),
                span(14, Some(1)),
                span(40, Some(49)),
            ],
        }
        .analyze()
        .unwrap();
        let summary = result
            .rows
            .iter()
            .map(|row| row.overlap.as_ref().map(|x| (x.count, x.shared_ms)))
            .collect::<Vec<_>>();
        assert_eq!(
            summary,
            [
                Some((4, 15)),
                Some((2, 2)),
                Some((2, 3)),
                Some((1, 2)),
                Some((1, 9)),
                None,
                None,
                None
            ]
        );
    }

    #[test]
    fn all_maximal_windows_split_when_the_members_change() {
        let row = |offset_ms, duration_ms| Row {
            overlap: None,
            offset_ms,
            duration_ms,
            state: State::Complete,
            issue: None,
            slow: false,
            phases: None,
        };
        let (_, sequential) = timeline(&mut [row(0, 5), row(5, 5)]);
        assert!(sequential.is_empty());
        let (stats, peaks) = timeline(&mut [
            row(0, 30),
            row(1, 4),
            row(7, 6),
            row(7, 3),
            row(9, 0),
            row(10, 3),
            row(18, 7),
            row(20, 8),
        ]);
        assert_eq!(stats.peak, 3);
        assert_eq!(
            peaks
                .iter()
                .map(|p| (p.offset_ms, p.duration_ms))
                .collect::<Vec<_>>(),
            [(7, 3), (10, 3), (20, 5)]
        );
    }

    #[test]
    fn network_redirects_cancellations_and_cache_hits_are_not_failures() {
        let row = |end_ms, status, error: Option<&str>, redirect| Observation {
            navigation_from: None,
            redirect_from: None,
            series_from: None,
            simulated_offline: false,
            sent_ms: None,
            response_ms: None,
            start_ms: 100,
            end_ms,
            status,
            error: error.map(String::from),
            redirect,
            cached: status == Some(304),
        };
        let result = Snapshot {
            include_clock: false,
            now_ms: 1100,
            observations: vec![
                row(None, None, None, false),
                row(Some(1200), None, Some("ERR_ABORTED"), false),
                row(Some(90), Some(304), None, false),
                row(Some(101), Some(302), None, true),
                row(Some(1100), Some(503), None, false),
                row(Some(1099), None, Some("ERR_NAME_NOT_RESOLVED"), false),
            ],
        }
        .analyze()
        .unwrap();
        assert_eq!(result.rows[2].duration_ms, 0);
        assert_eq!(result.rows[3].state, State::Redirect);
        assert_eq!(result.rows[4].issue, Some(Issue::Server));
        assert_eq!(result.rows[5].issue, Some(Issue::Dns));
        let s = result.summary;
        assert_eq!(
            (s.total, s.failed, s.slow, s.pending, s.cached),
            (6, 2, 2, 1, 1)
        );
    }
}
