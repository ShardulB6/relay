//! Core of the Relay Proxy app.
//!
//! A loopback HTTP server with two jobs:
//!
//! * `ANY /proxy?url=<target>` forwards a request to a model provider on behalf of the Relay
//!   browser extension. Browser-only headers (`Origin`, `Cookie`, `Sec-*`) are stripped on the
//!   way out and CORS headers are added on the way back, so provider APIs that reject browser
//!   origins can be used from the side panel. Responses are streamed.
//! * `GET /connect` is a WebSocket that each open side panel holds. It is how the app knows
//!   which browsers are connected.
//!
//! Only browser-extension origins are served. A web page cannot use this server as an open
//! proxy, because it cannot forge its `Origin` header.

mod proxy;
mod state;

use std::net::{Ipv4Addr, SocketAddr};
use std::sync::Arc;

use axum::routing::{any, get};
use axum::Router;
use tokio::net::TcpListener;

pub use state::{BrowserConnection, Hello, ProxyState, Snapshot};

pub const DEFAULT_PORT: u16 = 19790;
pub const VERSION: &str = env!("CARGO_PKG_VERSION");

/// The port from `RELAY_PROXY_PORT`, or [`DEFAULT_PORT`].
pub fn port_from_env() -> u16 {
    std::env::var("RELAY_PROXY_PORT")
        .ok()
        .and_then(|value| value.parse().ok())
        .unwrap_or(DEFAULT_PORT)
}

/// Bind the proxy to the loopback interface. Port 0 picks a free port.
pub async fn bind(port: u16) -> std::io::Result<TcpListener> {
    TcpListener::bind(SocketAddr::from((Ipv4Addr::LOCALHOST, port))).await
}

pub fn router(state: Arc<ProxyState>) -> Router {
    Router::new()
        .route("/health", get(proxy::health))
        .route("/connect", get(proxy::connect))
        .route("/proxy", any(proxy::forward))
        .with_state(proxy::App::new(state))
}

/// Serve on an already bound listener until the task is dropped.
pub async fn serve(listener: TcpListener, state: Arc<ProxyState>) -> std::io::Result<()> {
    state.set_address(listener.local_addr()?);
    axum::serve(listener, router(state)).await
}

/// Bind and serve. A failure (typically: the port is in use) is recorded in the state, so the
/// UI can show it, and returned.
pub async fn run(port: u16, state: Arc<ProxyState>) -> std::io::Result<()> {
    let result = match bind(port).await {
        Ok(listener) => serve(listener, state.clone()).await,
        Err(error) => Err(error),
    };
    if let Err(error) = &result {
        state.set_error(format!("Could not listen on 127.0.0.1:{port}: {error}"));
    }
    result
}
