use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use axum::body::Body;
use axum::http::HeaderMap;
use axum::response::Response;
use axum::routing::{get, post};
use axum::{Json, Router};
use futures_util::{SinkExt, StreamExt};
use relay_proxy_core::{bind, serve, ProxyState};
use serde_json::{json, Value};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::Message;

const EXTENSION: &str = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";

/// A stand-in for a model provider.
async fn upstream() -> SocketAddr {
    async fn echo(headers: HeaderMap, body: String) -> Json<Value> {
        let headers: serde_json::Map<String, Value> = headers
            .iter()
            .map(|(name, value)| (name.to_string(), json!(value.to_str().unwrap_or_default())))
            .collect();
        Json(json!({ "headers": headers, "body": body }))
    }
    async fn stream() -> Response {
        let chunks = futures_util::stream::unfold(0, |index| async move {
            if index == 3 {
                return None;
            }
            tokio::time::sleep(Duration::from_millis(150)).await;
            Some((
                Ok::<_, std::io::Error>(format!("data: {index}\n\n")),
                index + 1,
            ))
        });
        Response::builder()
            .header("content-type", "text/event-stream")
            .header("access-control-allow-origin", "https://only.example")
            .header("set-cookie", "session=1")
            .body(Body::from_stream(chunks))
            .unwrap()
    }
    let app = Router::new()
        .route("/echo", post(echo))
        .route("/stream", get(stream));
    let listener = bind(0).await.unwrap();
    let address = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    address
}

async fn proxy() -> (SocketAddr, Arc<ProxyState>) {
    let state = ProxyState::new();
    let listener = bind(0).await.unwrap();
    let address = listener.local_addr().unwrap();
    tokio::spawn(serve(listener, state.clone()));
    (address, state)
}

fn proxied(proxy: SocketAddr, target: &str) -> String {
    let query = url::form_urlencoded::Serializer::new(String::new())
        .append_pair("url", target)
        .finish();
    format!("http://{proxy}/proxy?{query}")
}

#[tokio::test]
async fn refuses_requests_that_do_not_come_from_an_extension() {
    let (proxy, _) = proxy().await;
    let upstream = upstream().await;
    let url = proxied(proxy, &format!("http://{upstream}/stream"));
    let client = reqwest::Client::new();

    let no_origin = client.get(&url).send().await.unwrap();
    assert_eq!(no_origin.status(), 403);

    let web_page = client
        .get(&url)
        .header("origin", "https://evil.example")
        .send()
        .await
        .unwrap();
    assert_eq!(web_page.status(), 403);
    assert!(web_page
        .headers()
        .get("access-control-allow-origin")
        .is_none());
}

#[tokio::test]
async fn forwards_the_request_without_browser_headers() {
    let (proxy, state) = proxy().await;
    let upstream = upstream().await;

    let response = reqwest::Client::new()
        .post(proxied(proxy, &format!("http://{upstream}/echo?a=1&b=two")))
        .header("origin", EXTENSION)
        .header("authorization", "Bearer sk-test")
        .header("cookie", "secret=1")
        .header("referer", "https://example.com/")
        .header("sec-fetch-mode", "cors")
        .header("x-relay-client", "panel-1")
        .header("x-custom", "kept")
        .body(r#"{"hello":"world"}"#)
        .send()
        .await
        .unwrap();

    assert_eq!(response.status(), 200);
    assert_eq!(response.headers()["access-control-allow-origin"], EXTENSION);
    let echoed: Value = response.json().await.unwrap();
    assert_eq!(echoed["body"], r#"{"hello":"world"}"#);
    let headers = &echoed["headers"];
    assert_eq!(headers["authorization"], "Bearer sk-test");
    assert_eq!(headers["x-custom"], "kept");
    assert_eq!(headers["content-length"], "17");
    assert_eq!(headers["host"], upstream.to_string());
    for stripped in [
        "origin",
        "cookie",
        "referer",
        "sec-fetch-mode",
        "x-relay-client",
    ] {
        assert!(
            headers.get(stripped).is_none(),
            "{stripped} must not be forwarded"
        );
    }
    assert_eq!(state.snapshot().total_requests, 1);
}

#[tokio::test]
async fn streams_the_response_and_replaces_upstream_cors() {
    let (proxy, _) = proxy().await;
    let upstream = upstream().await;

    let response = reqwest::Client::new()
        .get(proxied(proxy, &format!("http://{upstream}/stream")))
        .header("origin", EXTENSION)
        .send()
        .await
        .unwrap();

    assert_eq!(response.headers()["content-type"], "text/event-stream");
    assert_eq!(response.headers()["access-control-allow-origin"], EXTENSION);
    assert!(response.headers().get("set-cookie").is_none());

    // Chunks must arrive one by one, not after the upstream finished.
    let mut body = response.bytes_stream();
    let mut chunks = Vec::new();
    while let Some(chunk) = body.next().await {
        chunks.push(String::from_utf8(chunk.unwrap().to_vec()).unwrap());
    }
    assert_eq!(chunks, ["data: 0\n\n", "data: 1\n\n", "data: 2\n\n"]);
}

#[tokio::test]
async fn answers_preflight() {
    let (proxy, _) = proxy().await;
    let response = reqwest::Client::new()
        .request(
            reqwest::Method::OPTIONS,
            proxied(proxy, "https://api.example.com/v1/responses"),
        )
        .header("origin", EXTENSION)
        .header("access-control-request-method", "POST")
        .header(
            "access-control-request-headers",
            "authorization,content-type",
        )
        .send()
        .await
        .unwrap();

    assert_eq!(response.status(), 204);
    let headers = response.headers();
    assert_eq!(headers["access-control-allow-origin"], EXTENSION);
    assert_eq!(
        headers["access-control-allow-headers"],
        "authorization,content-type"
    );
    assert!(headers["access-control-allow-methods"]
        .to_str()
        .unwrap()
        .contains("POST"));
}

#[tokio::test]
async fn reports_bad_targets_and_unreachable_hosts() {
    let (proxy, _) = proxy().await;
    let client = reqwest::Client::new();

    let bad = client
        .get(proxied(proxy, "file:///etc/passwd"))
        .header("origin", EXTENSION)
        .send()
        .await
        .unwrap();
    assert_eq!(bad.status(), 400);

    // A port nothing listens on.
    let unused = bind(0).await.unwrap().local_addr().unwrap();
    let unreachable = client
        .get(proxied(proxy, &format!("http://{unused}/")))
        .header("origin", EXTENSION)
        .send()
        .await
        .unwrap();
    assert_eq!(unreachable.status(), 502);
    assert_eq!(
        unreachable.headers()["access-control-allow-origin"],
        EXTENSION
    );
    let body: Value = unreachable.json().await.unwrap();
    assert_eq!(body["error"]["source"], "relay-proxy");
}

async fn wait_for(state: &ProxyState, connections: usize) {
    let mut changes = state.subscribe();
    tokio::time::timeout(Duration::from_secs(5), async {
        while state.snapshot().connections.len() != connections {
            changes.changed().await.unwrap();
        }
    })
    .await
    .expect("connection count did not settle");
}

#[tokio::test]
async fn lists_connected_browsers_and_attributes_requests() {
    let (proxy, state) = proxy().await;
    let upstream = upstream().await;

    let mut request = format!("ws://{proxy}/connect")
        .into_client_request()
        .unwrap();
    request
        .headers_mut()
        .insert("origin", EXTENSION.parse().unwrap());
    let (mut socket, _) = tokio_tungstenite::connect_async(request).await.unwrap();
    let hello = json!({
        "type": "hello",
        "clientId": "panel-1",
        "browser": "Google Chrome",
        "browserVersion": "153",
        "platform": "macOS",
        "extensionVersion": "0.1.0",
    });
    socket
        .send(Message::Text(hello.to_string().into()))
        .await
        .unwrap();
    wait_for(&state, 1).await;

    reqwest::Client::new()
        .post(proxied(proxy, &format!("http://{upstream}/echo")))
        .header("origin", EXTENSION)
        .header("x-relay-client", "panel-1")
        .send()
        .await
        .unwrap();

    let snapshot = state.snapshot();
    let connection = &snapshot.connections[0];
    assert_eq!(connection.browser, "Google Chrome");
    assert_eq!(connection.origin, EXTENSION);
    assert_eq!(connection.requests, 1);
    assert_eq!(connection.last_host.as_deref(), Some("127.0.0.1"));

    socket.close(None).await.unwrap();
    wait_for(&state, 0).await;
}

#[tokio::test]
async fn rejects_malformed_and_incomplete_browser_handshakes() {
    let (proxy, state) = proxy().await;
    for hello in ["not json", r#"{"type":"hello","clientId":"panel-1"}"#] {
        let mut request = format!("ws://{proxy}/connect")
            .into_client_request()
            .unwrap();
        request
            .headers_mut()
            .insert("origin", EXTENSION.parse().unwrap());
        let (mut socket, _) = tokio_tungstenite::connect_async(request).await.unwrap();
        socket.send(Message::Text(hello.into())).await.unwrap();
        let response = tokio::time::timeout(Duration::from_secs(5), socket.next())
            .await
            .expect("invalid handshake was not disconnected");
        assert!(matches!(
            response,
            None | Some(Err(_)) | Some(Ok(Message::Close(_)))
        ));
        assert!(state.snapshot().connections.is_empty());
    }
}

#[tokio::test]
async fn refuses_websockets_from_web_pages() {
    let (proxy, state) = proxy().await;
    let mut request = format!("ws://{proxy}/connect")
        .into_client_request()
        .unwrap();
    request
        .headers_mut()
        .insert("origin", "https://evil.example".parse().unwrap());
    assert!(tokio_tungstenite::connect_async(request).await.is_err());
    assert!(state.snapshot().connections.is_empty());
}
