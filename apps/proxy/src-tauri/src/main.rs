// No console window next to the app on Windows release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::sync::Arc;

use relay_proxy_core::{port_from_env, ProxyState, Snapshot};
use tauri::{Emitter, State};

/// Event carrying a fresh [`Snapshot`] whenever the proxy state changes.
const STATE_EVENT: &str = "proxy-state";

#[tauri::command]
fn snapshot(state: State<'_, Arc<ProxyState>>) -> Snapshot {
    state.snapshot()
}

fn main() {
    let state = ProxyState::new();

    tauri::Builder::default()
        .manage(state.clone())
        .invoke_handler(tauri::generate_handler![snapshot])
        .setup(move |app| {
            // The server itself. A bind failure is recorded in the state and shown in the window.
            tauri::async_runtime::spawn(relay_proxy_core::run(port_from_env(), state.clone()));

            let handle = app.handle().clone();
            let mut changes = state.subscribe();
            tauri::async_runtime::spawn(async move {
                while changes.changed().await.is_ok() {
                    // Fails only while no window is listening; the next change sends again.
                    let _ = handle.emit(STATE_EVENT, state.snapshot());
                }
            });
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("failed to run the Relay Proxy app");
}
