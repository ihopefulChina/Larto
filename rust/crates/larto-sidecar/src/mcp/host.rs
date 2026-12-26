//! Private, bidirectional JSON-RPC over the child pipes. HTTP request IDs are
//! scoped to their connection, so only locally allocated IDs cross this boundary.
use serde::{Deserialize, Serialize};
use serde_json::{json, value::RawValue, Value};
use std::{collections::HashMap, io, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    sync::{mpsc, oneshot},
    time::timeout,
};

const MAX_PENDING: usize = 64;

// Do not decode and re-encode screenshots or arbitrary JavaScript strings.
// JSON.stringify can legitimately escape half of a UTF-16 pair after a DOM slice.
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Reply {
    jsonrpc: String,
    pub id: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<Box<RawValue>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<Box<RawValue>>,
}

pub(super) struct Call {
    method: &'static str,
    params: Value,
    reply: oneshot::Sender<Reply>,
}

#[derive(Clone)]
pub(super) struct Host(mpsc::Sender<Call>);

impl Host {
    pub(super) fn channel() -> (Self, mpsc::Receiver<Call>) {
        let (tx, rx) = mpsc::channel(MAX_PENDING);
        (Self(tx), rx)
    }

    pub(super) async fn request(&self, method: &'static str, params: Value) -> Option<Reply> {
        let (reply, result) = oneshot::channel();
        self.0
            .try_send(Call {
                method,
                params,
                reply,
            })
            .ok()?;
        // set_device may take 30 s. Never replay an operation after losing its reply.
        let seconds = if method == "mcp.guest" { 2 } else { 60 };
        timeout(Duration::from_secs(seconds), result)
            .await
            .ok()?
            .ok()
    }
}

async fn write(stdout: &mut tokio::io::Stdout, message: Value) -> io::Result<()> {
    let mut line = serde_json::to_vec(&message)?;
    line.push(b'\n');
    stdout.write_all(&line).await?;
    stdout.flush().await
}

pub(super) async fn run(
    port: u16,
    mut calls: mpsc::Receiver<Call>,
    catalog: &Value,
) -> io::Result<()> {
    let mut lines = BufReader::new(tokio::io::stdin()).lines();
    let mut stdout = tokio::io::stdout();
    let mut pending = HashMap::<u64, oneshot::Sender<Reply>>::new();
    let mut sequence = 0_u64;
    write(
        &mut stdout,
        json!({"jsonrpc":"2.0","method":"mcp.ready","params":{"port":port,"catalog":catalog}}),
    )
    .await?;
    loop {
        tokio::select! {
            line = lines.next_line() => {
                // Parent exit must tear down the listener even with an open SSE stream.
                let Some(line) = line? else { return Ok(()) };
                let response: Reply = serde_json::from_str(&line)?;
                if response.jsonrpc != "2.0" || response.result.is_some() == response.error.is_some() {
                    return Err(io::Error::from(io::ErrorKind::InvalidData));
                }
                if let Some(tx) = response.id.as_u64().and_then(|id| pending.remove(&id)) {
                    let _ = tx.send(response);
                }
            }
            call = calls.recv() => {
                let Some(call) = call else { return Ok(()) };
                pending.retain(|_, tx| !tx.is_closed());
                if call.reply.is_closed() || pending.len() >= MAX_PENDING {
                    continue;
                }
                sequence += 1;
                pending.insert(sequence, call.reply);
                write(&mut stdout, json!({
                    "jsonrpc":"2.0","id":sequence,"method":call.method,"params":call.params
                })).await?;
            }
        }
    }
}
