use std::io::{self, BufRead, Write};

fn main() {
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
        match larto_sidecar::handle_line(&line) {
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
