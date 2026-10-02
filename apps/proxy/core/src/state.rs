use std::net::SocketAddr;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tokio::sync::watch;

/// First message a side panel sends on its `/connect` socket.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Hello {
    pub client_id: String,
    pub browser: String,
    pub browser_version: String,
    pub platform: String,
    pub extension_version: String,
}

/// One open Relay side panel.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserConnection {
    pub id: u64,
    pub client_id: String,
    pub browser: String,
    pub browser_version: String,
    pub platform: String,
    pub extension_version: String,
    /// The extension origin, e.g. `chrome-extension://<id>`.
    pub origin: String,
    pub connected_at_ms: u64,
    /// Requests proxied for this panel.
    pub requests: u64,
    pub last_request_at_ms: Option<u64>,
    /// Host of the most recent proxied request.
    pub last_host: Option<String>,
}

/// What the UI renders.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub version: &'static str,
    /// Set once the server is listening.
    pub address: Option<String>,
    /// Set when the server could not start.
    pub error: Option<String>,
    pub connections: Vec<BrowserConnection>,
    pub total_requests: u64,
}

#[derive(Default)]
struct Inner {
    address: Option<SocketAddr>,
    error: Option<String>,
    connections: Vec<BrowserConnection>,
    next_id: u64,
    total_requests: u64,
}

/// Shared state of the proxy. Every change bumps a counter that [`ProxyState::subscribe`]rs
/// can await.
pub struct ProxyState {
    inner: Mutex<Inner>,
    changed: watch::Sender<u64>,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as u64)
        .unwrap_or_default()
}

impl ProxyState {
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            inner: Mutex::new(Inner::default()),
            changed: watch::channel(0).0,
        })
    }

    /// Resolves each time the snapshot changes.
    pub fn subscribe(&self) -> watch::Receiver<u64> {
        self.changed.subscribe()
    }

    pub fn snapshot(&self) -> Snapshot {
        let inner = self.lock();
        Snapshot {
            version: crate::VERSION,
            address: inner.address.map(|address| address.to_string()),
            error: inner.error.clone(),
            connections: inner.connections.clone(),
            total_requests: inner.total_requests,
        }
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        // The lock is never held across an await and the guarded code cannot panic.
        self.inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn update<T>(&self, change: impl FnOnce(&mut Inner) -> T) -> T {
        let result = change(&mut self.lock());
        self.changed.send_modify(|version| *version += 1);
        result
    }

    pub(crate) fn set_address(&self, address: SocketAddr) {
        self.update(|inner| {
            inner.address = Some(address);
            inner.error = None;
        });
    }

    pub(crate) fn set_error(&self, error: String) {
        self.update(|inner| inner.error = Some(error));
    }

    /// Register a side panel; returns the id to pass to [`ProxyState::disconnected`].
    pub(crate) fn connected(&self, hello: Hello, origin: String) -> u64 {
        self.update(|inner| {
            inner.next_id += 1;
            let id = inner.next_id;
            inner.connections.push(BrowserConnection {
                id,
                client_id: hello.client_id,
                browser: hello.browser,
                browser_version: hello.browser_version,
                platform: hello.platform,
                extension_version: hello.extension_version,
                origin,
                connected_at_ms: now_ms(),
                requests: 0,
                last_request_at_ms: None,
                last_host: None,
            });
            id
        })
    }

    pub(crate) fn disconnected(&self, id: u64) {
        self.update(|inner| inner.connections.retain(|connection| connection.id != id));
    }

    /// Count a proxied request, attributed to a side panel when its client id is known.
    pub(crate) fn request(&self, client_id: Option<&str>, host: &str) {
        self.update(|inner| {
            inner.total_requests += 1;
            let connection = client_id.and_then(|client_id| {
                inner
                    .connections
                    .iter_mut()
                    .find(|connection| connection.client_id == client_id)
            });
            if let Some(connection) = connection {
                connection.requests += 1;
                connection.last_request_at_ms = Some(now_ms());
                connection.last_host = Some(host.to_owned());
            }
        });
    }
}
