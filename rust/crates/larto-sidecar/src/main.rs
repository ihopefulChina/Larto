use std::io::{self, BufRead, Write};

fn main() {
    // Only the trusted host selects the profile. Individual RPC calls cannot supply paths.
    let profile = std::env::var_os("LARTO_SIDECAR_DATA_DIR").map(std::path::PathBuf::from);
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
        match larto_sidecar::handle_line_in(&line, profile.as_deref()) {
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
