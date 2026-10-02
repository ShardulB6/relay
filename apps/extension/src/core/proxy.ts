import { Emitter } from "./events.ts";
import type { SettingsStore } from "./settings.ts";

export type ProxyStatus = "off" | "connecting" | "connected" | "unreachable";

const RECONNECT_MS = 3000;

interface UserAgentData {
  brands?: { brand: string; version: string }[];
  platform?: string;
}

function describeBrowser() {
  const data = (navigator as Navigator & { userAgentData?: UserAgentData }).userAgentData;
  const brand =
    data?.brands?.find(({ brand }) => !/not.?a.?brand|^chromium$/i.test(brand)) ??
    data?.brands?.find(({ brand }) => /chromium/i.test(brand));
  return {
    browser: brand?.brand ?? "Chromium",
    browserVersion: brand?.version ?? "",
    platform: data?.platform ?? navigator.platform,
  };
}

/**
 * Client for the Relay Proxy desktop app. It keeps a presence connection open (so the app can
 * list this browser) and provides a `fetch` that tunnels provider requests through the app,
 * which strips browser-only headers and answers CORS.
 */
export class ProxyClient {
  readonly onStatus = new Emitter<ProxyStatus>();
  readonly clientId = crypto.randomUUID();
  #settings: SettingsStore;
  #status: ProxyStatus = "off";
  #socket?: WebSocket;
  #retry?: ReturnType<typeof setTimeout>;
  #target = "";

  constructor(settings: SettingsStore) {
    this.#settings = settings;
  }

  get status(): ProxyStatus {
    return this.#status;
  }

  /** Open the presence connection and keep it in sync with settings. */
  start(): void {
    this.#settings.onChange.on(() => this.#sync());
    this.#sync();
  }

  readonly fetch: typeof fetch = async (input, init) => {
    const { useProxy, proxyUrl } = this.#settings.value;
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!useProxy || !/^https?:/i.test(url) || url.startsWith(proxyUrl)) return fetch(input, init);

    const target = `${proxyUrl}/proxy?url=${encodeURIComponent(url)}`;
    const headers = new Headers(
      init?.headers ?? (input instanceof Request ? input.headers : undefined),
    );
    headers.set("x-relay-client", this.clientId);
    try {
      if (input instanceof Request) return await fetch(new Request(target, input), { headers });
      return await fetch(target, { ...init, headers });
    } catch (error) {
      if (error instanceof TypeError && !init?.signal?.aborted) {
        throw new Error(
          `Could not reach the Relay Proxy app at ${proxyUrl}. Start the app, or turn the proxy off in settings.`,
          { cause: error },
        );
      }
      throw error;
    }
  };

  #setStatus(status: ProxyStatus) {
    if (this.#status === status) return;
    this.#status = status;
    this.onStatus.emit(status);
  }

  #sync() {
    const { useProxy, proxyUrl } = this.#settings.value;
    const target = useProxy ? proxyUrl : "";
    if (target === this.#target) return;
    this.#target = target;
    clearTimeout(this.#retry);
    this.#socket?.close();
    this.#socket = undefined;
    if (!target) return this.#setStatus("off");
    this.#connect();
  }

  #connect() {
    const target = this.#target;
    if (this.#status !== "unreachable") this.#setStatus("connecting");
    let socket: WebSocket;
    try {
      socket = new WebSocket(`${target.replace(/^http/i, "ws")}/connect`);
    } catch {
      return this.#setStatus("unreachable");
    }
    this.#socket = socket;
    socket.addEventListener("open", () => {
      socket.send(
        JSON.stringify({
          type: "hello",
          clientId: this.clientId,
          extensionVersion: chrome.runtime.getManifest().version,
          ...describeBrowser(),
        }),
      );
      this.#setStatus("connected");
    });
    socket.addEventListener("close", () => {
      // A newer connection (settings changed) owns the status now.
      if (this.#socket !== socket) return;
      this.#setStatus("unreachable");
      this.#retry = setTimeout(() => this.#connect(), RECONNECT_MS);
    });
  }
}
