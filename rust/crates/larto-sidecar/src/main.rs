mod mcp;

use std::io::{self, BufRead, Write};

fn main() {
    let mut args = std::env::args().skip(1);
    let mode = args.next();
    if mode.as_deref() == Some("--mock-filters") {
        // The host may terminate the parent while this one-shot worker is
        // backtracking. Bound its lifetime even if the parent's timer is lost.
        if std::thread::Builder::new()
            .spawn(|| {
                std::thread::sleep(std::time::Duration::from_secs(3));
                std::process::exit(1);
            })
            .is_err()
        {
            std::process::exit(1);
        }
        if larto_sidecar::run_filter_worker().is_err() {
            std::process::exit(1);
        }
        return;
    }
    if mode.as_deref() == Some("--mcp") {
        let Some(port) = args.next().and_then(|value| value.parse::<u16>().ok()) else {
            std::process::exit(2);
        };
        let Some(version) = args.next() else {
            std::process::exit(2);
        };
        if let Err(error) = mcp::run(port, version) {
            std::process::exit(if error.kind() == io::ErrorKind::AddrInUse {
                98
            } else {
                1
            });
        }
        return;
    }
    // Only the trusted host selects the profile. Individual RPC calls cannot supply paths.
    let profile = std::env::var_os("LARTO_SIDECAR_DATA_DIR").map(std::path::PathBuf::from);
    let handle = match mode.as_deref() {
        Some("--account") => larto_sidecar::handle_account_line_in,
        Some("--preview-check") => larto_sidecar::handle_preview_line_in,
        Some("--saved-files") => larto_sidecar::handle_saved_files_line_in,
        _ => larto_sidecar::handle_line_in,
    };
    let stdin = io::stdin();
    let mut stdout = io::BufWriter::new(io::stdout().lock());
    for line in stdin.lock().lines() {
        let line = match line {
            Ok(line) => line,
            Err(error) => {
                eprintln!("larto-sidecar stdin error: {error}");
                break;
            }
        };
        match handle(&line, profile.as_deref()) {
            Ok(Some(response)) => {
                if let Err(error) = writeln!(stdout, "{response}").and_then(|_| stdout.flush()) {
                    eprintln!("larto-sidecar stdout error: {error}");
                    break;
                }
            }
            Ok(None) => {}
            Err(error) => eprintln!("larto-sidecar response error: {error}"),
        }
    }
}
