//! Platform-independent domain logic for the Rust migration of Larto.
//!
//! Electron remains the host while this crate is introduced.  The modules here
//! deliberately avoid Electron, WebKit, Chromium and operating-system APIs so
//! they can be tested on every supported build runner and later be reused by a
//! native host or a sidecar process.

pub mod activity;
pub mod addresses;
pub mod capture;
pub mod console;
pub mod device_search;
pub mod devices;
pub mod files;
pub mod http;
pub mod jsapi;
pub mod jsapi_diagnostics;
pub mod languages;
pub mod location;
pub mod mock_rules;
pub mod network;
pub mod permissions;
pub mod preview;
pub mod proxy;
pub mod scan;
pub mod settings;
pub mod shortcuts;
pub mod site_data;
pub mod sockets;
pub mod tenants;
pub mod toolbar;
pub mod url;
pub mod window;
