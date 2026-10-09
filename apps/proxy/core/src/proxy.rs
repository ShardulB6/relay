use std::sync::Arc;
use std::time::Duration;

use axum::body::Body;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Query, State};
use axum::http::header::{self, HeaderMap, HeaderName, HeaderValue};
use axum::http::{Method, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Deserialize;
use serde_json::json;

use crate::state::{Hello, ProxyState};
use crate::VERSION;

/// Origins that may use the proxy. Browsers set `Origin` themselves, so a web page cannot
/// claim one of these.
const EXTENSION_SCHEMES: [&str; 3] = [
    "chrome-extension://",
    "moz-extension://",
    "safari-web-extension://",
];
/// Request bodies are buffered so the upstream request carries a Content-Length.
const MAX_REQUEST_BODY: usize = 64 * 1024 * 1024;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(30);
const HELLO_TIMEOUT: Duration = Duration::from_secs(5);
const PING_INTERVAL: Duration = Duration::from_secs(20);

#[derive(Clone)]
pub(crate) struct App {
    state: Arc<ProxyState>,
    client: reqwest::Client,
}

impl App {
    pub(crate) fn new(state: Arc<ProxyState>) -> Self {
        let client = reqwest::Client::builder()
            // No overall timeout: model responses stream for minutes.
            .connect_timeout(CONNECT_TIMEOUT)
            .build()
            .expect("the HTTP client configuration is static and valid");
        Self { state, client }
    }
}

fn extension_origin(headers: &HeaderMap) -> Option<String> {
    let origin = headers.get(header::ORIGIN)?.to_str().ok()?;
    EXTENSION_SCHEMES
        .iter()
        .any(|scheme| origin.starts_with(scheme))
        .then(|| origin.to_owned())
}

fn add_cors(headers: &mut HeaderMap, origin: &str) {
    if let Ok(origin) = HeaderValue::from_str(origin) {
        headers.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin);
    }
    headers.insert(header::VARY, HeaderValue::from_static("Origin"));
    headers.insert(
        header::ACCESS_CONTROL_EXPOSE_HEADERS,
        HeaderValue::from_static("*"),
    );
}

fn error(status: StatusCode, message: impl Into<String>, origin: Option<&str>) -> Response {
    let body = json!({ "error": { "message": message.into(), "source": "relay-proxy" } });
    let mut response = (status, Json(body)).into_response();
    if let Some(origin) = origin {
        add_cors(response.headers_mut(), origin);
    }
    response
}

fn forbidden() -> Response {
    error(
        StatusCode::FORBIDDEN,
        "The Relay proxy only serves browser extensions.",
        None,
    )
}

/// Headers that describe the browser or the hop rather than the request itself.
fn forwards_request_header(name: &HeaderName) -> bool {
    let name = name.as_str();
    let dropped = matches!(
        name,
        "host"
            | "origin"
            | "referer"
            | "cookie"
            | "connection"
            | "keep-alive"
            | "content-length"
            | "transfer-encoding"
            | "accept-encoding"
            | "te"
            | "upgrade"
            | "x-relay-client"
    );
    !(dropped || name.starts_with("sec-") || name.starts_with("proxy-"))
}

fn forwards_response_header(name: &HeaderName) -> bool {
    let name = name.as_str();
    let dropped = matches!(
        name,
        "connection" | "keep-alive" | "transfer-encoding" | "set-cookie" | "te" | "upgrade"
    );
    // The upstream's own CORS policy is replaced by ours.
    !(dropped || name.starts_with("access-control-"))
}

pub(crate) async fn health(headers: HeaderMap) -> Response {
    let mut response = Json(json!({ "name": "relay-proxy", "version": VERSION })).into_response();
    if let Some(origin) = extension_origin(&headers) {
        add_cors(response.headers_mut(), &origin);
    }
    response
}

fn preflight(request_headers: &HeaderMap, origin: &str) -> Response {
    let mut response = StatusCode::NO_CONTENT.into_response();
    let headers = response.headers_mut();
    add_cors(headers, origin);
    headers.insert(
        header::ACCESS_CONTROL_ALLOW_METHODS,
        HeaderValue::from_static("GET, HEAD, POST, PUT, PATCH, DELETE"),
    );
    let allowed = request_headers
        .get(header::ACCESS_CONTROL_REQUEST_HEADERS)
        .cloned()
        .unwrap_or(HeaderValue::from_static("*"));
    headers.insert(header::ACCESS_CONTROL_ALLOW_HEADERS, allowed);
    headers.insert(
        header::ACCESS_CONTROL_MAX_AGE,
        HeaderValue::from_static("86400"),
    );
    // Chrome asks for this before a page may call a loopback address.
    headers.insert(
        HeaderName::from_static("access-control-allow-private-network"),
        HeaderValue::from_static("true"),
    );
    response
}

#[derive(Deserialize)]
pub(crate) struct ForwardQuery {
    url: String,
}

pub(crate) async fn forward(
    State(app): State<App>,
    method: Method,
    headers: HeaderMap,
    Query(query): Query<ForwardQuery>,
    body: Body,
) -> Response {
    let Some(origin) = extension_origin(&headers) else {
        return forbidden();
    };
    if method == Method::OPTIONS {
        return preflight(&headers, &origin);
    }

    let target = match url::Url::parse(&query.url) {
        Ok(url) if matches!(url.scheme(), "http" | "https") => url,
        _ => {
            return error(
                StatusCode::BAD_REQUEST,
                "The `url` parameter must be an absolute http(s) URL.",
                Some(&origin),
            )
        }
    };
    let host = target.host_str().unwrap_or_default().to_owned();
    let client_id = headers
        .get("x-relay-client")
        .and_then(|value| value.to_str().ok());
    app.state.request(client_id, &host);

    let body = match axum::body::to_bytes(body, MAX_REQUEST_BODY).await {
        Ok(body) => body,
        Err(_) => {
            return error(
                StatusCode::PAYLOAD_TOO_LARGE,
                "The request body is too large for the Relay proxy.",
                Some(&origin),
            )
        }
    };

    let mut request = app.client.request(method, target);
    for (name, value) in &headers {
        if forwards_request_header(name) {
            request = request.header(name, value);
        }
    }
    let upstream = match request.body(body).send().await {
        Ok(upstream) => upstream,
        Err(cause) => {
            return error(
                StatusCode::BAD_GATEWAY,
                format!("The Relay proxy could not reach {host}: {cause}"),
                Some(&origin),
            )
        }
    };

    let mut response = Response::new(Body::empty());
    *response.status_mut() = upstream.status();
    for (name, value) in upstream.headers() {
        if forwards_response_header(name) {
            response.headers_mut().append(name, value.clone());
        }
    }
    add_cors(response.headers_mut(), &origin);
    // Streamed, so server-sent events reach the side panel as they arrive.
    *response.body_mut() = Body::from_stream(upstream.bytes_stream());
    response
}

pub(crate) async fn connect(
    State(app): State<App>,
    headers: HeaderMap,
    upgrade: WebSocketUpgrade,
) -> Response {
    let Some(origin) = extension_origin(&headers) else {
        return forbidden();
    };
    upgrade.on_upgrade(move |socket| presence(socket, app.state, origin))
}

/// Keeps one side panel listed for as long as its socket stays open.
async fn presence(mut socket: WebSocket, state: Arc<ProxyState>, origin: String) {
    let hello = match tokio::time::timeout(HELLO_TIMEOUT, socket.recv()).await {
        Ok(Some(Ok(Message::Text(text)))) => match serde_json::from_str::<Hello>(&text) {
            Ok(hello) => hello,
            Err(_) => return,
        },
        _ => return,
    };
    let id = state.connected(hello, origin);

    let welcome = json!({ "type": "welcome", "version": VERSION }).to_string();
    let mut alive = socket.send(Message::Text(welcome.into())).await.is_ok();
    let mut ping = tokio::time::interval(PING_INTERVAL);
    while alive {
        tokio::select! {
            message = socket.recv() => {
                alive = matches!(message, Some(Ok(message)) if !matches!(message, Message::Close(_)));
            }
            _ = ping.tick() => {
                alive = socket.send(Message::Ping(Default::default())).await.is_ok();
            }
        }
    }
    state.disconnected(id);
}
