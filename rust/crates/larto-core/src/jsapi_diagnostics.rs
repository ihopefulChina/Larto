//! Evaluate a bounded snapshot only while the JSAPI inspector is open.
//! Labels, arbitrary method names, arguments and responses stay out of this protocol.
use crate::jsapi::*;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub mod summary;

const TRACE_LIMIT: usize = 300;

#[derive(Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "camelCase")]
enum Route {
    Config,
    Auth,
    Location,
    Clipboard,
    Files,
    Page,
    Event,
    Main,
    Shell,
    Fixed,
    Rule,
    PageRule,
    Unsupported,
}

#[derive(Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "camelCase")]
enum State {
    Pending,
    Ok,
    Failed,
    Interrupted,
}

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
enum Visibility {
    Hidden,
    Visible,
}

#[derive(Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "lowercase")]
enum AuthFlow {
    Code,
    Access,
}

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
enum AppKeyIssue {
    Case,
    Conflict,
}

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
enum AuthStop {
    Cancelled,
    Inactive,
    Superseded,
    Timeout,
    Refused,
    Closed,
}

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
enum FileIssue {
    Busy,
    Inactive,
    Temporary,
    Saved,
    Reads,
    Video,
    Image,
    Read,
    Io,
}

impl FileIssue {
    fn diagnosis(self) -> (i64, &'static str) {
        match self {
            Self::Busy => (107, "fileBusy"),
            Self::Inactive => (109, "fileInactive"),
            Self::Temporary => (208, "tempQuota"),
            Self::Saved => (208, "savedQuota"),
            Self::Reads => (208, "readQuota"),
            Self::Video => (208, "videoSize"),
            Self::Image => (210, "imageSize"),
            Self::Read => (210, "readSize"),
            Self::Io => (201, "fileIo"),
        }
    }
}

// Only coarse facts from the isolated preview are allowed. No link or raw error.
#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
enum PreviewIssue {
    Busy,
    External,
    ProxySetup,
    ProxyTimeout,
    LoadTimeout,
    Redirect,
    Empty,
    Download,
    Partial,
    Dns,
    Offline,
    Proxy,
    Timeout,
    Certificate,
    Connection,
    RestrictedPort,
    RedirectLimit,
    Blocked,
}

impl PreviewIssue {
    fn diagnosis(self) -> (i64, &'static str) {
        match self {
            Self::Busy => (1001, "previewBusy"),
            Self::External => (1001, "previewExternal"),
            Self::ProxySetup => (1014, "previewSetup"),
            Self::ProxyTimeout => (1014, "previewSetupTimeout"),
            Self::LoadTimeout => (1014, "previewLoadTimeout"),
            Self::Redirect => (1014, "previewRedirect"),
            Self::Empty => (1014, "previewEmpty"),
            Self::Download => (1014, "previewDownload"),
            Self::Partial => (1014, "previewPartial"),
            Self::Dns => (1014, "previewDns"),
            Self::Offline => (1014, "previewOffline"),
            Self::Proxy => (1014, "previewProxy"),
            Self::Timeout => (1014, "previewTimeout"),
            Self::Certificate => (1014, "previewCertificate"),
            Self::Connection => (1014, "previewConnection"),
            Self::RestrictedPort => (1014, "previewPort"),
            Self::RedirectLimit => (1014, "previewLoop"),
            Self::Blocked => (1014, "previewBlocked"),
        }
    }
}

// The renderer never sends wall time, the signed address or any input value.
// Integer ages are whole minutes at invocation, saturated to the range -11..11.
#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
enum ClockShape {
    Seconds,
    Text,
    Invalid,
}

#[derive(Deserialize, Clone, Copy)]
#[serde(untagged)]
enum SignClock {
    Minutes(i8),
    Shape(ClockShape),
}

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
enum SignChange {
    Path,
    Query,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum TransportIssue {
    Offline,
    Dns,
    Proxy,
    Timeout,
    Certificate,
    Connection,
    Blocked,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(untagged)]
enum AuthNetwork {
    Status(u16),
    Transport(TransportIssue),
}

impl AuthNetwork {
    fn hint(self) -> Option<&'static str> {
        use TransportIssue::*;
        Some(match self {
            Self::Status(401) => return None, // Expiry is handled before network diagnostics.
            Self::Status(403) => "authForbidden",
            Self::Status(407) | Self::Transport(Proxy) => "authProxy",
            Self::Status(408) | Self::Transport(Timeout) => "authTimeout",
            Self::Status(429) => "authRateLimit",
            Self::Status(400..=499) => "authRequest",
            Self::Status(500..=599) => "authServer",
            Self::Status(_) => return None,
            Self::Transport(Offline) => "authOffline",
            Self::Transport(Dns) => "authDns",
            Self::Transport(Certificate) => "authCertificate",
            Self::Transport(Connection) => "authConnection",
            Self::Transport(Blocked) => "authBlocked",
        })
    }
}

// The page is the only place where callback names and exceptions are available.
// Classify a delivery problem separately from the original API result.
#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
enum CallbackIssue {
    SameName,
    NameMissing,
    InvokeMissing,
    SubscribeMissing,
    Exception,
    Delivery,
}

impl CallbackIssue {
    fn note(self, state: State) -> &'static str {
        match self {
            Self::SameName => "sharedName",
            Self::NameMissing if state == State::Ok => "missingSuccess",
            Self::NameMissing => "missingFailure",
            Self::InvokeMissing => "missingInvoke",
            Self::SubscribeMissing => "missingSubscription",
            Self::Exception if state == State::Ok => "successException",
            Self::Exception => "failureException",
            Self::Delivery => "delivery",
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Call {
    route: Route,
    state: State,
    error_code: Option<i64>,
    current: bool,
    visibility: Option<Visibility>,
    auth_flow: Option<AuthFlow>,
    sign_clock: Option<SignClock>,
    sign_change: Option<SignChange>,
    non_text_state: Option<bool>,
    app_key_issue: Option<AppKeyIssue>,
    auth_stop: Option<AuthStop>,
    auth_network: Option<AuthNetwork>,
    file_issue: Option<FileIssue>,
    preview_issue: Option<PreviewIssue>,
    callback_issue: Option<CallbackIssue>,
    #[serde(default)]
    access_mock: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Snapshot {
    calls: Vec<Call>,
}

// Ordered positions let the renderer intersect a local search or one document
// with every category. A failed call also belongs to its route category.
#[derive(Serialize, Default)]
struct FilterIndex {
    failed: Vec<usize>,
    auth: Vec<usize>,
    mocked: Vec<usize>,
    pages: Vec<usize>,
    events: Vec<usize>,
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    by_filter: FilterIndex,
    // An HTTP response can share a number with an unrelated JSAPI error.
    // Only snapshot positions and numeric codes are indexed.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    by_code: BTreeMap<i64, Vec<usize>>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    by_http: BTreeMap<u16, Vec<usize>>,
    // Interleave simulated permission/identity checks and actual authentication.
    // Document boundaries remain local to the inspector.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    access_review: Vec<usize>,
    failed: usize,
    auth: usize,
    mocked: usize,
    config_index: Option<usize>,
    hints: Vec<&'static str>,
    // Supplementary checks never replace the actual API result or its hint.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    auth_notes: Vec<(usize, &'static str)>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    callback_notes: Vec<(usize, &'static str)>,
    /// (hidden, visible) indices. The renderer keeps the clock and document identity.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    resumes: Vec<(usize, usize)>,
}

impl Call {
    fn valid_diagnostic_fields(&self) -> bool {
        if self
            .error_code
            .is_some_and(|code| code.unsigned_abs() >= 1 << 53)
        {
            return false;
        }
        if self.callback_issue.is_some()
            && (self.route == Route::Event || !matches!(self.state, State::Ok | State::Failed))
        {
            return false;
        }
        if let Some(issue) = self.preview_issue {
            if self.route != Route::Main
                || self.state != State::Failed
                || self.error_code != Some(issue.diagnosis().0)
            {
                return false;
            }
        }
        if let Some(issue) = self.file_issue {
            if self.route != Route::Files
                || self.state != State::Failed
                || self.error_code != Some(issue.diagnosis().0)
            {
                return false;
            }
        }
        if self.auth_flow.is_some() && self.route != Route::Auth {
            return false;
        }
        if (self.sign_clock.is_some() || self.sign_change.is_some()) && self.route != Route::Config
        {
            return false;
        }
        if let Some(SignClock::Minutes(age)) = self.sign_clock {
            if !(-11..=11).contains(&age) {
                return false;
            }
        }
        if let Some(issue) = self.app_key_issue {
            if self.auth_flow.is_none()
                && !(self.route == Route::Config && matches!(issue, AppKeyIssue::Case))
            {
                return false;
            }
        }
        if let Some(problem) = self.auth_network {
            if !(self.route == Route::Config
                || (self.route == Route::Auth && self.auth_flow.is_some()))
                || self.state != State::Failed
                // DOMException codes remain unchanged on the page's auth callbacks.
                || (self.error_code != Some(i64::from(JSAPI_NETWORK))
                    && !(self.route == Route::Auth && matches!(problem, AuthNetwork::Transport(TransportIssue::Timeout))
                        && matches!(self.error_code, Some(20 | 23))))
                || problem.hint().is_none()
            {
                return false;
            }
        }
        if let Some(reason) = self.auth_stop {
            if !matches!(self.route, Route::Auth | Route::Config)
                || self.state != State::Failed
                || self.error_code != Some(i64::from(JSAPI_ACCESS_REFUSED))
                || (!matches!(reason, AuthStop::Cancelled | AuthStop::Inactive)
                    && self.auth_flow != Some(AuthFlow::Access))
            {
                return false;
            }
        }
        match self.non_text_state {
            None => true,
            Some(flag) => flag && self.auth_flow == Some(AuthFlow::Access),
        }
    }

    fn auth_notes(&self, index: usize, notes: &mut Vec<(usize, &'static str)>) {
        if let Some(issue) = self.app_key_issue {
            let note = match (issue, self.auth_flow) {
                (AppKeyIssue::Case, Some(AuthFlow::Access)) => "accessAppCase",
                (AppKeyIssue::Case, Some(AuthFlow::Code)) => "codeAppCase",
                (AppKeyIssue::Case, None) => "configAppCase",
                (AppKeyIssue::Conflict, Some(AuthFlow::Access)) => "accessAppConflict",
                (AppKeyIssue::Conflict, Some(AuthFlow::Code)) => "codeAppConflict",
                (AppKeyIssue::Conflict, None) => return, // rejected by valid_diagnostic_fields
            };
            notes.push((index, note));
        }
        if self.non_text_state == Some(true) {
            notes.push((index, "ignoredState"));
        }
        if let Some(clock) = self.sign_clock {
            let note = match clock {
                SignClock::Shape(ClockShape::Seconds) => Some("clockSeconds"),
                SignClock::Shape(ClockShape::Text) => Some("clockText"),
                SignClock::Shape(ClockShape::Invalid) => Some("clockInvalid"),
                SignClock::Minutes(age) if age >= 10 => Some("checkAge"),
                SignClock::Minutes(age) if age <= -10 => Some("checkAhead"),
                _ => None,
            };
            if let Some(note) = note {
                notes.push((index, note));
            }
        }
        match self.sign_change {
            Some(SignChange::Query) => notes.push((index, "routeQuery")),
            Some(SignChange::Path) => notes.push((index, "routePath")),
            None => {}
        }
    }

    fn hint(&self) -> &'static str {
        use Route::*;
        match self.state {
            State::Pending => return "pending",
            State::Interrupted => return "interrupted",
            _ => {}
        }
        // A user-specified failure can have exactly the same code as a real
        // authentication failure. Never diagnose it as a problem with a session.
        match self.route {
            Rule => return "rule",
            PageRule => return "pageRule",
            Fixed => return "fixed",
            Unsupported => return "unsupported",
            Page if self.state == State::Ok => return "page",
            Event => {
                return if self.state == State::Ok {
                    "event"
                } else {
                    "eventFailed"
                }
            }
            _ if self.state == State::Ok => return "ok",
            _ => {}
        }
        if let Some(issue) = self.file_issue {
            return issue.diagnosis().1;
        }
        if let Some(issue) = self.preview_issue {
            return issue.diagnosis().1;
        }
        if let Some(hint) = self.auth_network.and_then(AuthNetwork::hint) {
            return hint;
        }
        let code = self.error_code.and_then(|n| i32::try_from(n).ok());
        match (self.route, code) {
            (Config | Auth, Some(JSAPI_NOT_LOGGED_IN..=99991694)) => "login",
            // Interpret only the numeric result from the corresponding H5 API.
            // The code is never changed or returned to the guest by this RPC.
            (Config, Some(1012)) => "params",
            (Config, Some(305 | 10001)) => "network",
            (Config, Some(10002 | 2601001)) => "serverData",
            (Config, Some(333430 | 333450)) => "userApp",
            (Config, Some(333440)) => "appId",
            (Config, Some(333441)) => "signature",
            (Config, Some(333442)) => "ticket",
            (Config, Some(333443)) => "duplicate",
            (Config, Some(333444)) => "expired",
            (Config, Some(333445)) => "apiDenied",
            (Config, Some(333446)) => "apiUnknown",
            (Config, Some(333447)) => "domainMissing",
            (Config, Some(333448)) => "domainMismatch",
            (Config, Some(333449)) => "visibility",
            (Auth, Some(10200)) if self.auth_flow == Some(AuthFlow::Code) => "appId",
            (Auth, Some(10207 | 10210 | 10233)) if self.auth_flow == Some(AuthFlow::Code) => {
                "login"
            }
            (Auth, Some(10227 | 10232 | 10234)) if self.auth_flow == Some(AuthFlow::Code) => {
                "codeRetry"
            }
            (Auth, Some(10228)) if self.auth_flow == Some(AuthFlow::Code) => "visibility",
            (Auth, Some(10235)) if self.auth_flow == Some(AuthFlow::Code) => "redirectMissing",
            (Auth, Some(10236)) if self.auth_flow == Some(AuthFlow::Code) => "redirectMismatch",
            (Auth, Some(2700001)) if self.auth_flow == Some(AuthFlow::Access) => "login",
            (Auth, Some(2700002)) if self.auth_flow == Some(AuthFlow::Access) => "accessStopped",
            (Config | Auth, Some(JSAPI_ACCESS_REFUSED)) => match self.auth_stop {
                Some(AuthStop::Cancelled) => "authChanged",
                Some(AuthStop::Inactive) => "inactivePage",
                Some(AuthStop::Superseded) => "accessReplaced",
                Some(AuthStop::Timeout) => "accessTimeout",
                Some(AuthStop::Refused) => "accessDeclined",
                Some(AuthStop::Closed) => "promptClosed",
                None => "refused",
            },
            (Auth, Some(JSAPI_ACCESS_INTERNAL)) => "incomplete",
            (Location, Some(JSAPI_NOT_SUPPORTED)) => "location",
            (Clipboard, Some(JSAPI_USER_CANCEL)) => "permission",
            (Files, Some(103)) => "camera",
            (Files, Some(109)) => "reload",
            (Files, Some(107 | 1300001 | 1301001)) => "cancel",
            (Files, Some(201 | 203 | 207 | 213 | 214)) => "filePath",
            (Files, Some(204)) => "fileExists",
            (Files, Some(208)) => "fileQuota",
            (Files, Some(210)) => "fileSize",
            (Files, Some(1300003)) => "imageCompress",
            (Files, Some(1300012)) => "imageSave",
            (Files, Some(1300009 | 1300011)) => "fileImage",
            (Files, Some(1301002 | 1301003 | 1301011)) => "fileVideo",
            (Files, Some(1301004)) => "videoDuration",
            (Files, Some(1301012)) => "videoSave",
            (_, Some(JSAPI_USER_CANCEL)) => "cancel",
            (_, Some(JSAPI_INVALID_PARAM | 1000001)) => "params",
            (_, Some(JSAPI_NETWORK)) => "network",
            (Config, _) => "verify",
            (Auth, _) => "auth",
            _ => "failed",
        }
    }
}

impl Snapshot {
    pub fn analyze(&self) -> Option<Report> {
        if self.calls.len() > TRACE_LIMIT
            || self.calls.iter().any(|c| {
                !c.valid_diagnostic_fields()
                    || (c.access_mock
                        && !matches!(c.route, Route::Fixed | Route::Rule | Route::PageRule))
            })
        {
            return None;
        }
        let mut report = Report::default();
        let compare_access = self.calls.iter().any(|call| call.access_mock);
        let mut hidden = None;
        for (index, call) in self.calls.iter().enumerate() {
            if !call.current {
                hidden = None;
            } else if call.route == Route::Page && call.state == State::Ok {
                match call.visibility {
                    Some(Visibility::Hidden) => {
                        // Chromium and Electron may both notify the same transition.
                        hidden.get_or_insert(index);
                    }
                    Some(Visibility::Visible) => {
                        if let Some(start) = hidden.take() {
                            report.resumes.push((start, index));
                        }
                    }
                    None => {}
                }
            }
            if call.route == Route::Config && call.current {
                report.config_index = Some(index);
            }
            if compare_access
                && (call.access_mock || matches!(call.route, Route::Auth | Route::Config))
            {
                report.access_review.push(index);
            }
            match call.route {
                Route::Auth | Route::Config => report.by_filter.auth.push(index),
                Route::Rule | Route::PageRule | Route::Fixed => report.by_filter.mocked.push(index),
                Route::Page => report.by_filter.pages.push(index),
                Route::Event => report.by_filter.events.push(index),
                _ => {}
            }
            if call.state == State::Failed {
                report.by_filter.failed.push(index);
                if let Some(code) = call.error_code {
                    report.by_code.entry(code).or_default().push(index);
                }
                if let Some(AuthNetwork::Status(status)) = call.auth_network {
                    report.by_http.entry(status).or_default().push(index);
                }
            }
            report.hints.push(call.hint());
            call.auth_notes(index, &mut report.auth_notes);
            if let Some(issue) = call.callback_issue {
                report.callback_notes.push((index, issue.note(call.state)));
            }
        }
        report.auth = report.by_filter.auth.len();
        report.failed = report.by_filter.failed.len();
        report.mocked = report.by_filter.mocked.len();
        Some(report)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn error_codes_must_round_trip_through_javascript_numbers() {
        let boundary = 1_i64 << 53;
        for code in [
            i64::MIN,
            -boundary,
            1 - boundary,
            0,
            boundary - 1,
            boundary,
            i64::MAX,
        ] {
            let input: Snapshot = serde_json::from_value(json!({"calls":[
                {"route":"main","state":"failed","current":true,"errorCode":code}
            ]}))
            .unwrap();
            let report = input.analyze();
            if code > -boundary && code < boundary {
                assert_eq!(report.unwrap().by_code[&code], [0]);
            } else {
                assert!(report.is_none());
            }
        }
    }

    #[test]
    fn index_failed_codes_separately_from_auth_http_status() {
        let input: Snapshot = serde_json::from_value(json!({"calls":[
            {"route":"files","state":"failed","errorCode":1301001,"current":true},
            {"route":"unsupported","state":"failed","errorCode":1001,"current":true},
            {"route":"rule","state":"failed","errorCode":429,"current":false},
            {"route":"config","state":"failed","errorCode":1014,"authNetwork":429,"current":true},
            {"route":"auth","authFlow":"code","state":"failed","errorCode":1014,"authNetwork":"offline","current":true},
            {"route":"auth","authFlow":"code","state":"failed","errorCode":1014,"authNetwork":429,"current":true},
            {"route":"main","state":"ok","errorCode":429,"current":true},
            {"route":"event","state":"failed","current":false}
        ]})).unwrap();
        let report = input.analyze().unwrap();
        assert_eq!(report.by_code[&1001], [1]);
        assert_eq!(report.by_code[&1301001], [0]);
        assert_eq!(report.by_code[&429], [2]);
        assert_eq!(report.by_code[&1014], [3, 4, 5]);
        assert_eq!(report.by_http[&429], [3, 5]);
        assert_eq!(report.failed, 7);
    }

    #[test]
    fn callback_diagnostics_do_not_change_the_business_result_or_auth_hint() {
        let input:Snapshot = serde_json::from_value(json!({"calls":[
            {"route":"pageRule","state":"ok","current":true,"callbackIssue":"sameName"},
            {"route":"auth","state":"failed","errorCode":99991691,"current":true,"callbackIssue":"nameMissing"},
            {"route":"fixed","state":"ok","current":false,"callbackIssue":"exception"},
            {"route":"shell","state":"ok","current":true,"callbackIssue":"nameMissing"},
            {"route":"main","state":"failed","current":true,"callbackIssue":"exception"}
        ]})).unwrap();
        let r = input.analyze().unwrap();
        assert_eq!(r.by_filter.failed, [1, 4]);
        assert_eq!(r.by_filter.mocked, [0, 2]);
        assert_eq!(r.hints[1], "login");
        assert_eq!(
            r.callback_notes,
            [
                (0, "sharedName"),
                (1, "missingFailure"),
                (2, "successException"),
                (3, "missingSuccess"),
                (4, "failureException")
            ]
        );
    }

    #[test]
    fn only_settled_invocations_can_report_callback_issues() {
        for (route, state) in [
            ("event", "ok"),
            ("main", "pending"),
            ("shell", "interrupted"),
        ] {
            let input: Snapshot = serde_json::from_value(json!({"calls":[{"route":route,"state":state,"current":true,"callbackIssue":"delivery"}]})).unwrap();
            assert!(input.analyze().is_none());
        }
        for extra in [
            json!({"callbackIssue":"private"}),
            json!({"callbackName":"private"}),
            json!({"callId":1}),
        ] {
            let mut call = json!({"route":"main","state":"ok","current":true});
            call.as_object_mut()
                .unwrap()
                .extend(extra.as_object().unwrap().clone());
            assert!(serde_json::from_value::<Snapshot>(json!({"calls":[call]})).is_err());
        }
    }

    #[test]
    fn preview_diagnostics_are_limited_to_failed_main_calls() {
        let call = |code, issue| json!({"route":"main","current":true,"state":"failed","errorCode":code,"previewIssue":issue});
        let calls = [
            call(1001, "external"),
            call(1014, "proxyTimeout"),
            call(1014, "connection"),
            call(1014, "redirect"),
            call(1014, "empty"),
        ];
        let input: Snapshot = serde_json::from_value(json!({"calls":calls})).unwrap();
        assert_eq!(
            input.analyze().unwrap().hints,
            [
                "previewExternal",
                "previewSetupTimeout",
                "previewConnection",
                "previewRedirect",
                "previewEmpty"
            ]
        );
        for (key, val) in [
            ("errorCode", json!(1002)),
            ("route", json!("pageRule")),
            ("state", json!("ok")),
        ] {
            let mut bad = call(1014, "proxySetup");
            bad[key] = val;
            let input: Snapshot = serde_json::from_value(json!({"calls":[bad]})).unwrap();
            assert!(input.analyze().is_none());
        }
        assert!(
            serde_json::from_value::<Snapshot>(json!({"calls":[call(1014,"private")]})).is_err()
        );
    }

    #[test]
    fn file_failures_require_consistent_route_state_and_code() {
        let call = |code, issue| json!({"route":"files","current":true,"state":"failed","errorCode":code,"fileIssue":issue});
        let mut calls = vec![
            call(107, "busy"),
            call(109, "inactive"),
            call(208, "temporary"),
            call(208, "saved"),
            call(208, "reads"),
            call(210, "image"),
            call(210, "read"),
        ];
        for code in [107, 1300003, 1300012] {
            calls.push(json!({"route":"files","state":"failed","current":true,"errorCode":code}));
        }
        let input: Snapshot = serde_json::from_value(json!({"calls":calls})).unwrap();
        assert_eq!(
            input.analyze().unwrap().hints,
            [
                "fileBusy",
                "fileInactive",
                "tempQuota",
                "savedQuota",
                "readQuota",
                "imageSize",
                "readSize",
                "cancel",
                "imageCompress",
                "imageSave"
            ]
        );
        for (key, val) in [
            ("errorCode", json!(208)),
            ("route", json!("rule")),
            ("state", json!("ok")),
        ] {
            let mut bad = call(107, "busy");
            bad[key] = val;
            let input: Snapshot = serde_json::from_value(json!({"calls":[bad]})).unwrap();
            assert!(input.analyze().is_none());
        }
        assert!(serde_json::from_value::<Snapshot>(json!({"calls":[call(107,"path")]})).is_err());
    }

    #[test]
    fn auth_network_only_applies_to_failed_real_auth_calls() {
        let base = json!({"route":"config","state":"failed","errorCode":1014,"current":true,"authNetwork":429});
        let report = |call: &serde_json::Value| {
            serde_json::from_value::<Snapshot>(json!({"calls":[call]}))
                .ok()?
                .analyze()
        };
        assert_eq!(report(&base).unwrap().hints, ["authRateLimit"]);
        for code in [20, 23] {
            let mut call = json!({"route":"auth","authFlow":"access","state":"failed","errorCode":code,"current":true,"authNetwork":"timeout"});
            assert_eq!(report(&call).unwrap().hints, ["authTimeout"]);
            call["authNetwork"] = json!(429);
            assert!(report(&call).is_none());
            call.as_object_mut().unwrap().remove("authNetwork");
            assert_ne!(report(&call).unwrap().hints, ["authTimeout"]);
        }
        for (key, value) in [
            ("route", json!("rule")),
            ("route", json!("auth")),
            ("state", json!("ok")),
            ("errorCode", json!(99991691)),
            ("authNetwork", json!(401)),
            ("authNetwork", json!(600)),
            ("authNetwork", json!(301)),
            ("authNetwork", json!(403.5)),
            ("authNetwork", json!("private")),
        ] {
            let mut bad = base.clone();
            bad[key] = value;
            assert!(report(&bad).is_none());
        }
    }

    #[test]
    fn separates_local_auth_stops_from_remote_errors_and_mock_results() {
        let access = json!({"route":"auth","authFlow":"access","state":"failed","errorCode":20047,"current":false});
        let mut calls = vec![
            access.clone(),
            json!({"route":"rule","state":"failed","errorCode":20047,"current":true}),
        ];
        for reason in [
            "superseded",
            "timeout",
            "refused",
            "closed",
            "cancelled",
            "inactive",
        ] {
            let mut call = access.clone();
            call["authStop"] = json!(reason);
            calls.push(call);
        }
        calls[2]["appKeyIssue"] = json!("conflict");
        calls[2]["nonTextState"] = json!(true);
        let snapshot: Snapshot = serde_json::from_value(json!({"calls":calls})).unwrap();
        let report = snapshot.analyze().unwrap();
        assert_eq!(
            report.hints,
            [
                "refused",
                "rule",
                "accessReplaced",
                "accessTimeout",
                "accessDeclined",
                "promptClosed",
                "authChanged",
                "inactivePage"
            ]
        );
        assert_eq!(
            report.auth_notes,
            [(2, "accessAppConflict"), (2, "ignoredState")]
        );
    }

    #[test]
    fn checks_inputs_by_original_position_without_reclassifying_auth_results() {
        let calls = json!([
            {"route":"config","state":"failed","current":false,"errorCode":99991691,"signClock":"seconds","signChange":"path"},
            {"route":"config","state":"pending","current":true,"signClock":9,"signChange":"query"},
            {"route":"config","state":"ok","current":true,"signClock":10},
            {"route":"config","state":"interrupted","current":true,"signClock":-10},
            {"route":"auth","authFlow":"access","state":"failed","current":true,"errorCode":2700002,"nonTextState":true},
            {"route":"config","state":"ok","current":true,"signClock":-9},
        ]);
        let snapshot: Snapshot = serde_json::from_value(json!({"calls":calls})).unwrap();
        let report = snapshot.analyze().unwrap();
        assert_eq!(report.config_index, Some(5));
        assert_eq!(
            report.hints,
            [
                "login",
                "pending",
                "ok",
                "interrupted",
                "accessStopped",
                "ok"
            ]
        );
        assert_eq!(
            report.auth_notes,
            [
                (0, "clockSeconds"),
                (0, "routePath"),
                (1, "routeQuery"),
                (2, "checkAge"),
                (3, "checkAhead"),
                (4, "ignoredState")
            ]
        );
    }

    #[test]
    fn pairs_completed_page_transitions_without_crossing_documents_or_counting_duplicates() {
        let hidden = json!({"route":"page","state":"ok","current":true,"visibility":"hidden"});
        let visible = json!({"visibility":"visible", "route":"page","state":"ok","current":true});
        let calls = json!([
            hidden, {"route":"page","state":"ok","current":false}, visible,
            hidden, hidden,
            {"visibility":"visible","route":"pageRule","state":"ok","current":true},
            {"visibility":"visible","route":"page","state":"failed","current":true},
            visible, visible, hidden, visible, hidden
        ]);
        let snapshot: Snapshot = serde_json::from_value(json!({"calls": calls})).unwrap();
        assert_eq!(snapshot.analyze().unwrap().resumes, [(3, 7), (9, 10)]);
    }

    #[test]
    fn indexes_failures_and_routes_independently_in_capture_order() {
        let sample = |route, state, current| json!({"route":route,"state":state,"current":current});
        let calls = [
            sample("event", "failed", false),
            sample("pageRule", "failed", false),
            sample("config", "interrupted", false),
            sample("page", "ok", true),
            sample("auth", "failed", true),
            sample("event", "ok", true),
            sample("rule", "ok", true),
            sample("fixed", "failed", true),
            sample("shell", "failed", true),
        ];
        let s: Snapshot = serde_json::from_value(json!({"calls":calls})).unwrap();
        let r = s.analyze().unwrap();
        assert_eq!(r.by_filter.failed, [0, 1, 4, 7, 8]);
        assert_eq!(r.by_filter.auth, [2, 4]);
        assert_eq!(r.by_filter.mocked, [1, 6, 7]);
        assert_eq!(r.by_filter.pages, [3]);
        assert_eq!(r.by_filter.events, [0, 5]);
        assert_eq!(r.config_index, None);
        let full: Snapshot = serde_json::from_value(json!({"calls":vec![&calls[0]; 300]})).unwrap();
        let r = full.analyze().unwrap();
        assert_eq!(r.by_filter.events, (0..300).collect::<Vec<_>>());
        assert_eq!(r.by_filter.failed, r.by_filter.events);
    }

    #[test]
    fn scopes_auth_hints_to_the_actual_route_and_flow() {
        let sample = |route, auth_flow, error| json!({"route":route, "authFlow":auth_flow, "state":"failed", "current":true, "errorCode":error});
        let calls = [
            sample("config", None, 333441),
            sample("pageRule", None, 333441),
            sample("auth", Some("code"), 10236),
            sample("auth", Some("access"), 10236),
            sample("auth", Some("access"), 2700001),
            sample("auth", None, 2700001),
        ];
        let s: Snapshot = serde_json::from_value(json!({"calls":calls})).unwrap();
        assert_eq!(
            s.analyze().unwrap().hints,
            [
                "signature",
                "pageRule",
                "redirectMismatch",
                "auth",
                "login",
                "auth"
            ]
        );
        let s: Snapshot =
            serde_json::from_value(json!({"calls":[sample("rule",Some("code"),10236)]})).unwrap();
        assert!(s.analyze().is_none());
    }

    #[test]
    fn permission_comparison_preserves_order_and_does_not_promote_mocks() {
        let call = |route: &str, marked: bool| {
            json!({
                "route":route,"state":"failed","errorCode":99991691,"current":true,"accessMock":marked
            })
        };
        let calls = vec![
            call("config", false),
            call("rule", false),
            call("fixed", true),
            call("pageRule", true),
            call("auth", false),
            call("rule", true),
        ];
        let s: Snapshot = serde_json::from_value(json!({"calls":calls})).unwrap();
        let report = s.analyze().unwrap();
        assert_eq!(report.access_review, [0, 2, 3, 4, 5]);
        assert_eq!(report.by_filter.auth, [0, 4]);
        assert_eq!(report.by_filter.mocked, [1, 2, 3, 5]);
        assert_eq!(
            report.hints,
            ["login", "rule", "fixed", "pageRule", "login", "rule"]
        );
        for route in [
            "main",
            "shell",
            "config",
            "auth",
            "event",
            "page",
            "unsupported",
        ] {
            let input: Snapshot =
                serde_json::from_value(json!({"calls":[call(route,true)]})).unwrap();
            assert!(input.analyze().is_none());
        }
        let input: Snapshot =
            serde_json::from_value(json!({"calls":[call("auth",false)]})).unwrap();
        let output = serde_json::to_value(input.analyze().unwrap()).unwrap();
        assert!(output.get("accessReview").is_none());
    }

    #[test]
    fn only_current_config_counts_and_failures_respect_their_route() {
        let sample = |route: &str, error, current| json!({"route":route,"state":"failed","errorCode":error,"current":current});
        let calls = vec![
            sample("config", JSAPI_NOT_LOGGED_IN, true),
            sample("rule", JSAPI_NOT_LOGGED_IN, true),
            sample("pageRule", JSAPI_USER_CANCEL, true),
            sample("location", JSAPI_NOT_SUPPORTED, true),
            sample("unsupported", JSAPI_NOT_SUPPORTED, true),
            sample("clipboard", JSAPI_USER_CANCEL, true),
            sample("config", JSAPI_NETWORK, true),
            sample("config", JSAPI_INVALID_PARAM, false),
        ];
        let s: Snapshot = serde_json::from_value(json!({"calls":calls})).unwrap();
        let r = s.analyze().unwrap();
        assert_eq!(r.config_index, Some(6));
        assert_eq!((r.auth, r.mocked, r.failed), (3, 2, 8));
        assert_eq!(
            r.hints,
            [
                "login",
                "rule",
                "pageRule",
                "location",
                "unsupported",
                "permission",
                "network",
                "params"
            ]
        );
    }
}
