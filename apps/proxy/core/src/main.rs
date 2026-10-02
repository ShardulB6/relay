//! Headless Relay proxy: the same server the desktop app runs, without a window.
//! Useful on machines without a display. `RELAY_PROXY_PORT` overrides the port.

use relay_proxy_core::{port_from_env, run, ProxyState};

#[tokio::main]
async fn main() -> std::io::Result<()> {
    let state = ProxyState::new();
    let mut changes = state.subscribe();
    let server = tokio::spawn(run(port_from_env(), state.clone()));

    let log = async {
        let mut announced = false;
        let mut listed = 0;
        while changes.changed().await.is_ok() {
            let snapshot = state.snapshot();
            if let (false, Some(address)) = (announced, &snapshot.address) {
                println!("Relay proxy listening on http://{address}");
                announced = true;
            }
            if snapshot.connections.len() == listed {
                continue;
            }
            listed = snapshot.connections.len();
            println!("{listed} browser(s) connected");
            for connection in &snapshot.connections {
                println!(
                    "  {} {} on {} ({})",
                    connection.browser,
                    connection.browser_version,
                    connection.platform,
                    connection.origin
                );
            }
        }
    };

    tokio::select! {
        result = server => result.unwrap_or_else(|error| Err(std::io::Error::other(error))),
        _ = log => Ok(()),
        _ = tokio::signal::ctrl_c() => Ok(()),
    }
}
