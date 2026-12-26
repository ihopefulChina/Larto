//! RegExp lookarounds and backreferences can backtrack indefinitely. Only the
//! standalone mock.match RPC uses this worker. It accepts one batch of filters,
//! has no profile or RPC dispatcher, and returns just an index.
use super::DispatchError;
use larto_core::mock_rules::{first_match, MockParamRule, MockRule};
use serde_json::{Map, Value};
use std::io::{self, Write};
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::time::Duration;

pub fn run_filter_worker() -> io::Result<()> {
    let (groups, params): (Vec<Vec<MockParamRule>>, Map<String, Value>) =
        serde_json::from_reader(io::stdin().lock())?;
    let index = first_match(groups.iter().map(Vec::as_slice), &params)
        .map_err(|_| io::Error::other("mock expression exceeds engine limits"))?;
    serde_json::to_writer(io::stdout().lock(), &index)?;
    Ok(())
}

pub(super) fn select<'a>(
    rows: &[&'a MockRule],
    params: &Map<String, Value>,
) -> Result<Option<&'a MockRule>, DispatchError> {
    let Some(first) = rows.first() else {
        return Ok(None);
    };
    if first.param_rules.iter().all(|item| item.reg_exp.is_empty()) {
        return Ok(Some(first));
    }
    let groups: Vec<_> = rows.iter().map(|row| &row.param_rules).collect();
    let failed = || DispatchError {
        code: -32010,
        message: "Mock filter evaluation failed".into(),
    };
    let input = serde_json::to_vec(&(groups, params)).map_err(|_| failed())?;
    let mut command = Command::new(std::env::current_exe().map_err(|_| failed())?);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    let mut child = command
        .arg("--mock-filters")
        .env_remove("LARTO_SIDECAR_DATA_DIR")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| failed())?;
    let mut stdin = child.stdin.take().expect("piped stdin");
    let stdout = child.stdout.take().expect("piped stdout");
    // Include both pipe transfers in the deadline. Reap the worker even on
    // write errors, crashes and timeouts, before serving the next request.
    let (send, recv) = mpsc::channel();
    let worker = std::thread::Builder::new().spawn(move || {
        let sent = stdin.write_all(&input);
        drop(stdin);
        if sent.is_ok() {
            let _ = send.send(serde_json::from_reader::<_, Option<usize>>(stdout));
        }
    });
    let reply = recv.recv_timeout(Duration::from_secs(1));
    if reply.is_err() {
        let _ = child.kill();
    }
    let status = child.wait();
    if let Ok(worker) = worker {
        let _ = worker.join();
    }
    match reply {
        Err(mpsc::RecvTimeoutError::Timeout) => Err(DispatchError {
            code: -32011,
            message: "Mock filter evaluation timed out".into(),
        }),
        Ok(Ok(index)) if status.is_ok_and(|s| s.success()) => index
            .map(|i| rows.get(i).copied().ok_or_else(failed))
            .transpose(),
        _ => Err(failed()),
    }
}
