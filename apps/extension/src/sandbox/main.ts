import {
  connect,
  type Browser,
  type ElementHandle,
  type Page,
  type ScreenshotOptions,
} from "puppeteer-core/lib/puppeteer/puppeteer-core-browser.js";

import {
  CONNECT_MESSAGE,
  type HostMessage,
  type SandboxMessage,
  type ScriptApiManifest,
} from "../plugins/browser/protocol.ts";
import { describeError, formatLogArgs, serializeValue, truncate } from "./serialize.ts";
import { resolveRefInPage, snapshotInPage, type SnapshotOptions } from "./snapshot.ts";
import { PortTransport } from "./transport.ts";

// This page is the script runtime. It is a sandboxed extension page: `new Function` is allowed
// here, and chrome.* APIs are not available. Everything privileged goes through the host port.

let port: MessagePort | undefined;
const post = (message: SandboxMessage) => port?.postMessage(message);

// ---------------------------------------------------------------------------------------------
// RPC to host-side script APIs

let rpcSeq = 0;
const pendingRpc = new Map<
  number,
  { resolve: (value: unknown) => void; reject: (error: Error) => void }
>();

function rpc<T = unknown>(api: string, method: string, args: unknown[] = []): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const id = ++rpcSeq;
    pendingRpc.set(id, { resolve: resolve as (value: unknown) => void, reject });
    post({ type: "rpc", id, api, method, args });
  });
}

/** `name.method(...)` proxies for APIs registered by plugins on the host side. */
let pluginApis: Record<string, Record<string, (...args: unknown[]) => Promise<unknown>>> = {};

function buildPluginApis(manifests: ScriptApiManifest[]) {
  pluginApis = {};
  for (const { name, methods } of manifests) {
    const api: Record<string, (...args: unknown[]) => Promise<unknown>> = {};
    for (const method of methods) api[method] = (...args) => rpc(name, method, args);
    pluginApis[name] = api;
  }
}

// ---------------------------------------------------------------------------------------------
// Tabs: one Puppeteer connection per attached tab

interface TabInfo {
  id: number;
  title: string;
  url: string;
  active: boolean;
  windowId: number;
}

interface AttachedTab {
  browser: Browser;
  page: Page;
}

const transports = new Map<number, PortTransport>();
const attachedTabs = new Map<number, Promise<AttachedTab>>();

async function attachTab(tabId: number): Promise<AttachedTab> {
  // The host attaches chrome.debugger to the tab and starts piping CDP for it.
  await rpc("tabs", "attach", [tabId]);
  const transport = new PortTransport((message) => post({ type: "cdp", tabId, message }));
  transports.set(tabId, transport);
  const browser = await connect({ transport, defaultViewport: null });
  const [page] = await browser.pages();
  if (!page) throw new Error(`Tab ${tabId} exposes no page to control`);
  return { browser, page };
}

function pageForTab(tabId: number): Promise<Page> {
  let attached = attachedTabs.get(tabId);
  if (!attached) {
    attached = attachTab(tabId);
    attachedTabs.set(tabId, attached);
    attached.catch(() => {
      attachedTabs.delete(tabId);
      transports.delete(tabId);
    });
  }
  return attached.then((tab) => tab.page);
}

function tabClosed(tabId: number) {
  transports.get(tabId)?.remoteClosed();
  transports.delete(tabId);
  attachedTabs.delete(tabId);
}

const tabs = {
  /** All open tabs: `{ id, title, url, active, windowId }`. */
  list: () => rpc<TabInfo[]>("tabs", "list"),
  /** The tab the user is looking at. */
  current: () => rpc<TabInfo | null>("tabs", "current"),
  /** Open a new tab, wait for it to load, and return its Page. */
  async open(url: string, options: { active?: boolean } = {}): Promise<Page> {
    const tab = await rpc<TabInfo>("tabs", "create", [{ active: options.active ?? true }]);
    const page = await pageForTab(tab.id);
    await page.goto(url);
    return page;
  },
  /** A Page for any tab id from `tabs.list()`. */
  page: (tabId: number) => pageForTab(tabId),
  /** Bring a tab to the front. */
  activate: (tabId: number) => rpc<void>("tabs", "activate", [tabId]),
  close: (tabId: number) => rpc<void>("tabs", "close", [tabId]),
};

// ---------------------------------------------------------------------------------------------
// Script helpers

/** A stand-in for `page` when the active tab cannot be controlled; fails on first use. */
function unavailablePage(reason: string): Page {
  return new Proxy({} as Page, {
    get(_target, property) {
      // Lets `await page` and promise checks pass through without throwing.
      if (property === "then") return undefined;
      throw new Error(reason);
    },
  });
}

async function resolveRef(page: Page, id: string): Promise<ElementHandle<Element>> {
  const handle = await page.evaluateHandle(resolveRefInPage, id);
  const element = handle.asElement() as ElementHandle<Element> | null;
  if (!element) {
    await handle.dispose();
    throw new Error(
      `Unknown or stale ref "${id}". Refs only live until the next snapshot() or navigation; take a new snapshot.`,
    );
  }
  return element;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Persists across executions until the sandbox is reset. */
const state: Record<string, unknown> = {};

// ---------------------------------------------------------------------------------------------
// Execution

const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor as new (
  ...args: string[]
) => (...args: unknown[]) => Promise<unknown>;

function compile(code: string, names: string[]) {
  try {
    // A single expression returns its value without an explicit `return`.
    return new AsyncFunction(...names, `return (\n${code}\n);`);
  } catch {
    return new AsyncFunction(...names, code);
  }
}

async function execute(message: Extract<HostMessage, { type: "exec" }>) {
  const logs: string[] = [];
  const log =
    (level: string) =>
    (...args: unknown[]) => {
      const line = truncate(`${level === "log" ? "" : `[${level}] `}${formatLogArgs(args)}`, 4000);
      logs.push(line);
      post({ type: "log", execId: message.id, line });
    };
  const scriptConsole = {
    log: log("log"),
    info: log("log"),
    debug: log("debug"),
    warn: log("warn"),
    error: log("error"),
  };

  let page: Page;
  if (message.tabId === null) {
    page = unavailablePage(message.pageError ?? "There is no active tab to control.");
  } else {
    try {
      page = await pageForTab(message.tabId);
    } catch (error) {
      page = unavailablePage(
        `The active tab cannot be controlled (${describeError(error)}). Browser-internal pages such as chrome:// are protected; use tabs.open(url) or tabs.page(id) for another tab.`,
      );
    }
  }

  const scope: Record<string, unknown> = {
    ...pluginApis,
    page,
    tabs,
    state,
    console: scriptConsole,
    sleep,
    snapshot: (options: SnapshotOptions & { page?: Page } = {}) => {
      const { page: target = page, ...rest } = options;
      return target.evaluate(snapshotInPage, rest);
    },
    ref: (id: string, target: Page = page) => resolveRef(target, id),
    screenshot: (options: ScreenshotOptions & { page?: Page } = {}) => {
      const { page: target = page, ...rest } = options;
      return target.screenshot({ type: "jpeg", quality: 70, ...rest });
    },
  };

  try {
    const names = Object.keys(scope);
    const value = await compile(message.code, names)(...names.map((name) => scope[name]));
    const { text, images } = serializeValue(value);
    post({ type: "exec-result", id: message.id, result: { ok: true, value: text, logs, images } });
  } catch (error) {
    post({
      type: "exec-result",
      id: message.id,
      result: { ok: false, error: describeError(error), logs, images: [] },
    });
  }
}

// ---------------------------------------------------------------------------------------------
// Host port

function onHostMessage(message: HostMessage) {
  switch (message.type) {
    case "init":
      buildPluginApis(message.apis);
      break;
    case "exec":
      void execute(message);
      break;
    case "cdp":
      transports.get(message.tabId)?.onmessage?.(message.message);
      break;
    case "cdp-closed":
      tabClosed(message.tabId);
      break;
    case "rpc-result": {
      const pending = pendingRpc.get(message.id);
      pendingRpc.delete(message.id);
      if (message.ok) pending?.resolve(message.value);
      else pending?.reject(new Error(message.error));
      break;
    }
  }
}

window.addEventListener("message", (event) => {
  if (event.source !== window.parent || event.data !== CONNECT_MESSAGE) return;
  port = event.ports[0];
  if (!port) return;
  port.onmessage = (portEvent: MessageEvent<HostMessage>) => onHostMessage(portEvent.data);
  post({ type: "ready" });
});
