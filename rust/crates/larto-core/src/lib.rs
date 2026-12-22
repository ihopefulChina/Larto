//! Platform-independent domain logic for the Rust migration of Larto.
//!
//! Electron remains the host while this crate is introduced.  The modules here
//! deliberately avoid Electron, WebKit, Chromium and operating-system APIs so
//! they can be tested on every supported build runner and later be reused by a
//! native host or a sidecar process.

pub mod devices;
pub mod http;
pub mod jsapi;
pub mod mock_rules;
pub mod preview;
pub mod settings;
pub mod url;
pub mod window;
