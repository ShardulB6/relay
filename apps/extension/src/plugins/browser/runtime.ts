import { ExtensionTransport } from "puppeteer-core/internal/cdp/ExtensionTransport.js";

import type { ScriptApi } from "../../core/plugin.ts";
import {
  CONNECT_MESSAGE,
  type ExecResult,
  type HostMessage,
  type SandboxMessage,
} from "./protocol.ts";

export interface ExecuteOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  onLog?: (line: string) => void;
}

interface TabInfo {
  id: number;
  title: string;
  url: string;
  active: boolean;
  windowId: number;
}

const DEFAULT_TIMEOUT_MS = 60_000;

function tabInfo(tab: chrome.tabs.Tab): TabInfo {
  return {
    id: tab.id ?? -1,
    title: tab.title ?? "",
    url: tab.url ?? tab.pendingUrl ?? "",
    active: tab.active,
    windowId: tab.windowId,
  };
}

async function currentTab(): Promise<chrome.tabs.Tab | undefined> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

/**
 * Owns the sandbox iframe that runs model-written scripts and bridges its Puppeteer
 * connections to tabs through chrome.debugger.
 */
export class ScriptRuntime {
  #frame?: HTMLIFrameElement;
  #port?: Promise<MessagePort>;
  #debuggers = new Map<number, ExtensionTransport>();
  #executions = new Map<string, { settle: (result: ExecResult) => void; logs: string[] }>();
  #onLogs = new Map<string, (line: string) => void>();
  #apis: () => readonly ScriptApi[];
  #onAttachedChange: (tabIds: number[]) => void;
  #seq = 0;

  constructor(
    apis: () => readonly ScriptApi[],
    onAttachedChange: (tabIds: number[]) => void = () => {},
  ) {
    this.#apis = apis;
    this.#onAttachedChange = onAttachedChange;
    chrome.debugger.onDetach.addListener((source) => {
      if (source.tabId !== undefined) this.#dropDebugger(source.tabId, true);
    });
    // ExtensionTransport.close() always calls chrome.debugger.detach, which rejects when the
    // user or the browser already detached. That rejection is expected.
    window.addEventListener("unhandledrejection", (event) => {
      if (/not attached|No tab with given id/i.test(String(event.reason?.message))) {
        event.preventDefault();
      }
    });
  }

  /** Run a script in the sandbox against the tab the user is looking at. */
  async execute(code: string, options: ExecuteOptions = {}): Promise<ExecResult> {
    const port = await this.#connect();
    const id = `x${++this.#seq}`;
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const tab = await currentTab();

    return new Promise<ExecResult>((resolve) => {
      const logs: string[] = [];
      const finish = (result: ExecResult) => {
        clearTimeout(timer);
        options.signal?.removeEventListener("abort", onAbort);
        this.#executions.delete(id);
        this.#onLogs.delete(id);
        resolve(result);
      };
      // A running script cannot be interrupted from outside, so stopping one means discarding
      // the whole sandbox (and with it `state`).
      const kill = (error: string) => {
        this.#executions.delete(id);
        this.reset();
        finish({ ok: false, error, logs, images: [] });
      };
      const onAbort = () => kill("Script aborted by the user. The sandbox was reset.");
      const timer = setTimeout(
        () =>
          kill(
            `Script timed out after ${Math.round(timeoutMs / 1000)}s and the sandbox was reset (state cleared). Split the work into smaller scripts or pass a larger timeoutMs.`,
          ),
        timeoutMs,
      );

      this.#executions.set(id, { settle: finish, logs });
      if (options.onLog) this.#onLogs.set(id, options.onLog);
      if (options.signal?.aborted) return onAbort();
      options.signal?.addEventListener("abort", onAbort, { once: true });

      const message: HostMessage = {
        type: "exec",
        id,
        code,
        tabId: tab?.id ?? null,
      };
      port.postMessage(message);
    });
  }

  /** Detach from every tab. Scripts re-attach on demand. */
  detachAll(): void {
    for (const tabId of this.#debuggers.keys()) this.#dropDebugger(tabId, true);
  }

  /** Throw away the sandbox: kills running scripts, clears `state`, detaches all tabs. */
  reset(): void {
    for (const tabId of this.#debuggers.keys()) this.#dropDebugger(tabId, false);
    this.#frame?.remove();
    this.#frame = undefined;
    this.#port = undefined;
    for (const [, execution] of this.#executions) {
      execution.settle({
        ok: false,
        error: "The script sandbox was reset while this script was running.",
        logs: execution.logs,
        images: [],
      });
    }
  }

  #connect(): Promise<MessagePort> {
    this.#port ??= new Promise<MessagePort>((resolve, reject) => {
      const frame = document.createElement("iframe");
      frame.hidden = true;
      frame.src = chrome.runtime.getURL("sandbox.html");
      frame.addEventListener("error", () => reject(new Error("Script sandbox failed to load")));
      frame.addEventListener("load", () => {
        const channel = new MessageChannel();
        channel.port1.onmessage = (event: MessageEvent<SandboxMessage>) => {
          if (event.data.type === "ready") {
            const apis = this.#apis().map((api) => ({
              name: api.name,
              methods: Object.keys(api.methods),
            }));
            channel.port1.postMessage({ type: "init", apis } satisfies HostMessage);
            resolve(channel.port1);
            return;
          }
          void this.#onSandboxMessage(channel.port1, event.data);
        };
        frame.contentWindow?.postMessage(CONNECT_MESSAGE, "*", [channel.port2]);
      });
      this.#frame = frame;
      document.body.append(frame);
    });
    return this.#port;
  }

  async #onSandboxMessage(port: MessagePort, message: SandboxMessage) {
    switch (message.type) {
      case "cdp":
        this.#debuggers.get(message.tabId)?.send(message.message);
        break;
      case "log": {
        this.#executions.get(message.execId)?.logs.push(message.line);
        this.#onLogs.get(message.execId)?.(message.line);
        break;
      }
      case "exec-result":
        this.#executions.get(message.id)?.settle(message.result);
        break;
      case "rpc": {
        let reply: HostMessage;
        try {
          const value = await this.#callApi(port, message.api, message.method, message.args);
          reply = { type: "rpc-result", id: message.id, ok: true, value };
        } catch (error) {
          reply = {
            type: "rpc-result",
            id: message.id,
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          };
        }
        port.postMessage(reply);
        break;
      }
    }
  }

  async #callApi(port: MessagePort, api: string, method: string, args: unknown[]) {
    if (api === "tabs") return this.#tabsApi(port, method, args);
    const target = this.#apis().find((candidate) => candidate.name === api);
    const fn = target?.methods[method] as ((...args: unknown[]) => unknown) | undefined;
    if (!fn) throw new Error(`Unknown script API ${api}.${method}`);
    return fn(...args);
  }

  async #tabsApi(port: MessagePort, method: string, args: unknown[]): Promise<unknown> {
    switch (method) {
      case "list":
        return (await chrome.tabs.query({})).map(tabInfo);
      case "current": {
        const tab = await currentTab();
        return tab ? tabInfo(tab) : null;
      }
      case "create": {
        const { active = true } = (args[0] ?? {}) as { active?: boolean };
        return tabInfo(await chrome.tabs.create({ url: "about:blank", active }));
      }
      case "attach":
        return this.#attach(port, args[0] as number);
      case "activate": {
        const tab = await chrome.tabs.update(args[0] as number, { active: true });
        if (tab) await chrome.windows.update(tab.windowId, { focused: true });
        return;
      }
      case "close":
        return chrome.tabs.remove(args[0] as number);
      default:
        throw new Error(`Unknown script API tabs.${method}`);
    }
  }

  async #attach(port: MessagePort, tabId: number): Promise<void> {
    if (this.#debuggers.has(tabId)) return;
    const transport = await ExtensionTransport.connectTab(tabId);
    transport.onmessage = (message) => {
      port.postMessage({ type: "cdp", tabId, message } satisfies HostMessage);
    };
    this.#debuggers.set(tabId, transport);
    this.#onAttachedChange([...this.#debuggers.keys()]);
  }

  #dropDebugger(tabId: number, notifySandbox: boolean) {
    const transport = this.#debuggers.get(tabId);
    if (!transport) return;
    this.#debuggers.delete(tabId);
    transport.close();
    this.#onAttachedChange([...this.#debuggers.keys()]);
    if (notifySandbox) {
      void this.#port?.then((port) => {
        port.postMessage({ type: "cdp-closed", tabId } satisfies HostMessage);
      });
    }
  }
}
