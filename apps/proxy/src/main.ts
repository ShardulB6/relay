import "./style.css";

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

interface BrowserConnection {
  id: number;
  browser: string;
  browserVersion: string;
  platform: string;
  extensionVersion: string;
  origin: string;
  connectedAtMs: number;
  requests: number;
  lastRequestAtMs: number | null;
  lastHost: string | null;
}

interface Snapshot {
  version: string;
  address: string | null;
  error: string | null;
  connections: BrowserConnection[];
  totalRequests: number;
}

const app = document.querySelector<HTMLElement>("#app")!;

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function time(ms: number): string {
  return new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function renderConnection(connection: BrowserConnection): HTMLElement {
  const item = element("li", "connection");
  const title = element("div", "connection-title");
  title.append(
    element("strong", "", `${connection.browser} ${connection.browserVersion}`.trim()),
    element("span", "muted", connection.platform),
  );
  const activity = connection.lastHost
    ? `${connection.requests} requests, last to ${connection.lastHost}`
    : "No requests yet";
  item.append(
    title,
    element("div", "muted", `Connected ${time(connection.connectedAtMs)} · ${activity}`),
    element("div", "muted origin", `Relay ${connection.extensionVersion} · ${connection.origin}`),
  );
  return item;
}

function render(snapshot: Snapshot) {
  const status = element("section", snapshot.error ? "status error" : "status");
  if (snapshot.error) {
    status.setAttribute("role", "alert");
    status.append(element("strong", "", "Proxy is not running"), element("p", "", snapshot.error));
  } else if (snapshot.address) {
    status.append(
      element("strong", "", "Proxy is running"),
      element("p", "", `http://${snapshot.address}`),
      element("p", "muted", `${snapshot.totalRequests} requests forwarded`),
    );
  } else {
    status.append(element("strong", "", "Starting…"));
  }

  const browsers = element("section", "browsers");
  browsers.append(element("h2", "", `Connected browsers (${snapshot.connections.length})`));
  if (snapshot.connections.length === 0) {
    browsers.append(
      element(
        "p",
        "muted",
        "None yet. Open the Relay side panel in a browser with the extension installed.",
      ),
    );
  } else {
    const list = element("ul", "connections");
    list.append(...snapshot.connections.map(renderConnection));
    browsers.append(list);
  }

  app.replaceChildren(
    status,
    browsers,
    element("footer", "muted", `Relay Proxy ${snapshot.version}`),
  );
}

try {
  await listen<Snapshot>("proxy-state", (event) => render(event.payload));
  render(await invoke<Snapshot>("snapshot"));
} catch (error) {
  // Opened in a plain browser tab (`vp dev` without Tauri): there is no backend to talk to.
  app.replaceChildren(
    element(
      "p",
      "status error",
      `This page only works inside the Relay Proxy app. (${String(error)})`,
    ),
  );
}
