use super::{params_object, DispatchError};
use serde::Deserialize;
use serde_json::{json, Value};
use std::io::ErrorKind;
use std::net::{Ipv4Addr, SocketAddr};
use std::num::NonZeroU16;
use std::path::Path;
use std::time::Duration;
use tokio::net::TcpSocket;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Target {
    address: Ipv4Addr,
    port: NonZeroU16,
}

pub(super) fn dispatch(
    method: &str,
    params: &Value,
    _: Option<&Path>,
) -> Result<Value, DispatchError> {
    match method {
        "preview.lan_ready" if params_object(params)?.is_empty() => Ok(json!(true)),
        "preview.check_lan" => {
            let invalid = || DispatchError::invalid_params("invalid local preview target");
            params_object(params)?;
            let target: Target = serde_json::from_value(params.clone()).map_err(|_| invalid())?;
            let [first, ..] = target.address.octets();
            if first == 0 || first == 127 || first >= 224 {
                return Err(invalid());
            }
            Ok(json!(connect(target.address, target.port.get())))
        }
        _ => Err(DispatchError::method_not_found(method)),
    }
}

// The host has already checked that this exact address belongs to the selected
// local interface. Bind to it as well, so removal cannot reroute the connection.
// No DNS, proxy, HTTP, TLS, page credentials or application bytes.
fn connect(address: Ipv4Addr, port: u16) -> &'static str {
    let Ok(runtime) = tokio::runtime::Builder::new_current_thread()
        .enable_io()
        .enable_time()
        .build()
    else {
        return "failed";
    };
    runtime.block_on(async {
        let Ok(socket) = TcpSocket::new_v4() else {
            return "failed";
        };
        if socket.bind(SocketAddr::from((address, 0))).is_err() {
            return "failed";
        }
        let peer = SocketAddr::from((address, port));
        if !matches!(socket.local_addr(), Ok(local) if local.ip() == peer.ip() && local != peer) {
            return "failed";
        }
        match tokio::time::timeout(Duration::from_millis(1100), socket.connect(peer)).await {
            Ok(Ok(_)) => "connected",
            Ok(Err(error)) if error.kind() == ErrorKind::ConnectionRefused => "refused",
            Ok(Err(error)) if error.kind() == ErrorKind::TimedOut => "timeout",
            Err(_) => "timeout",
            _ => "failed",
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;
    use std::net::TcpListener;

    #[test]
    fn preview_check_opens_once_without_sending_a_request() {
        let ip = Ipv4Addr::LOCALHOST;
        let listener = TcpListener::bind((ip, 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        assert_eq!(connect(ip, port), "connected");
        let (mut stream, _) = listener.accept().unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(1)))
            .unwrap();
        assert_eq!(stream.read(&mut [0; 1]).unwrap(), 0);
        listener.set_nonblocking(true).unwrap();
        assert_eq!(listener.accept().unwrap_err().kind(), ErrorKind::WouldBlock);
    }

    #[test]
    fn preview_check_private_mode_rejects_invalid_targets_and_other_methods() {
        for params in [
            json!({"address":"127.0.0.1","port":3000}),
            json!({"address":"0.0.0.0","port":3000}),
            json!({"address":"224.0.0.1","port":3000}),
            json!({"address":"localhost","port":3000}),
            json!({"address":"::1","port":3000}),
            json!({"address":"192.0.2.1","port":0}),
            json!({"address":"192.0.2.1","port":65536}),
            json!({"address":"192.0.2.1","port":3000,"url":"/"}),
            json!(["192.0.2.1", 3000]),
        ] {
            assert_eq!(
                dispatch("preview.check_lan", &params, None)
                    .unwrap_err()
                    .code,
                -32602
            );
        }
        assert_eq!(
            dispatch("settings.load", &json!({}), None)
                .unwrap_err()
                .code,
            -32601
        );
        assert_eq!(
            super::super::dispatch_method("preview.check_lan", &json!({}), None)
                .unwrap_err()
                .code,
            -32601
        );
    }
}
