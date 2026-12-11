import { bool, int, obj, str, type Static } from "@earendil-works/pi-schema";
import {
  connect,
  ExtensionTransport,
  type Browser,
  type Page,
} from "puppeteer-core/lib/puppeteer/puppeteer-core-browser.js";

import type { KeyValueStore } from "../../core/storage.ts";
import { KnownSites } from "./approval.ts";

/** How many tabs Relay may have open at once, kept in the browser plugin's storage. */
export const MAX_OPEN_TABS_KEY = "maxOpenTabs";
export const DEFAULT_MAX_OPEN_TABS = 5;
export const MAX_OPEN_TABS_ERROR = "Max open tabs must be a whole number of at least 1.";

/**
 * The tab limit the user entered: a whole number of at least 1, or undefined when invalid.
 */
export function parseMaxOpenTabs(input: string): number | undefined {
  const text = input.trim();
  if (!/^\d+$/.test(text)) return undefined;
  const value = Number(text);
  return Number.isSafeInteger(value) && value >= 1 ? value : undefined;
}

/** How many tabs Relay may have open at once. */
export async function maxOpenTabs(storage: KeyValueStore): Promise<number> {
  return (await storage.get<number>(MAX_OPEN_TABS_KEY)) ?? DEFAULT_MAX_OPEN_TABS;
}

/** Store how many tabs Relay may have open at once. */
export async function setMaxOpenTabs(storage: KeyValueStore, limit: number): Promise<void> {
  if (!Number.isSafeInteger(limit) || limit < 1) {
    throw new Error(MAX_OPEN_TABS_ERROR);
  }
  await storage.set(MAX_OPEN_TABS_KEY, limit);
}

/** A reserved slot for a tab `tabs_open` is about to create. */
export interface TabSlot {
  /** Promote the reservation once the tab is opened and ready. */
  opened(tabId: number): void;
  /** Release the reservation when opening failed before completing. */
  release(): void;
}

function tabLimitError(limit: number, openIds: readonly number[]): Error {
  const noun = limit === 1 ? "1 tab" : `${limit} tabs`;
  const ids = openIds.length > 0 ? ` (open tabIds: ${openIds.join(", ")})` : "";
  return new Error(
    `Relay can only have ${noun} open at a time${ids}. Close a tab with tools.tabs_close({ tabId }) or reuse an existing tab with tools.page_goto({ url, tabId }).`,
  );
}

/**
 * Tracks tabs Relay opened with `tabs_open` during the side panel's lifetime and enforces the
 * configured limit on how many it may have open at once. Slots free up when Relay or the user
 * closes a tab.
 */
export class OpenedTabs {
  #storage: KeyValueStore;
  /** Each open tab, with the sites the user let Relay take it to. */
  #open = new Map<number, KnownSites>();
  #pending = 0;

  constructor(storage: KeyValueStore) {
    this.#storage = storage;
    chrome.tabs.onRemoved.addListener((tabId) => {
      this.#open.delete(tabId);
    });
  }

  /**
   * Reserve a slot for a new tab, failing when Relay already has the configured limit open (or
   * being opened). Must be paired with exactly one call to `opened(tabId)` or `release()`.
   */
  async reserve(): Promise<TabSlot> {
    const limit = await maxOpenTabs(this.#storage);
    if (this.#open.size + this.#pending >= limit) {
      throw tabLimitError(limit, [...this.#open.keys()]);
    }
    this.#pending++;
    return {
      opened: (tabId: number) => {
        this.#pending--;
        this.#open.set(tabId, new KnownSites());
      },
      release: () => {
        this.#pending--;
      },
    };
  }

  /** Whether Relay opened `tabId`, and it is still open. */
  has(tabId: number): boolean {
    return this.#open.has(tabId);
  }

  /** Record that the user let Relay take `tabId`, if Relay opened it, to `site`. */
  went(tabId: number, site: string): void {
    this.#open.get(tabId)?.add(site);
  }

  /** Whether the user let Relay take `tabId` to `site`. */
  wentTo(tabId: number, site: string): boolean {
    return this.#open.get(tabId)?.has(site) ?? false;
  }

  /** Record that `tabId` was closed, freeing its slot at once. */
  closed(tabId: number): void {
    this.#open.delete(tabId);
  }
}

export const TabSchema = obj({
  id: int(),
  title: str(),
  url: str(),
  active: bool(),
  windowId: int(),
});

export type TabInfo = Static<typeof TabSchema>;

export function tabInfo(tab: chrome.tabs.Tab): TabInfo {
  return {
    id: tab.id ?? -1,
    title: tab.title ?? "",
    url: tab.url ?? tab.pendingUrl ?? "",
    active: tab.active,
    windowId: tab.windowId,
  };
}

/** The tab the user is looking at. */
export async function activeTab(): Promise<chrome.tabs.Tab | undefined> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

/**
 * Why Chrome detached the debugger from a tab Relay was controlling. Besides the tab closing, Chrome
 * detaches when a frame of another extension appears in the page, such as the popup a password
 * manager shows when an email field gets focus. It also refuses to attach while that frame is there.
 */
export function detachedError(tabId: number, reason: string): Error {
  if (reason === "canceled_by_user") {
    return new Error(`The user stopped Relay from controlling tab ${tabId}.`);
  }
  return new Error(
    `Chrome stopped Relay from controlling tab ${tabId}. Either the tab closed, or another extension (often a password manager or autofill tool) opened its own popup inside the page, which Chrome does not allow Relay to control. Do not retry: ask the user to close that popup or turn the extension off for this site, then take a new snapshot.`,
  );
}

/** One Puppeteer connection per tab, attached through chrome.debugger on first use. */
export class AttachedTabs {
  #browsers = new Map<number, Promise<Browser>>();
  #lost = new Map<number, AbortController>();
  #onChange: (tabIds: number[]) => void;

  constructor(onChange: (tabIds: number[]) => void = () => {}) {
    this.#onChange = onChange;
    chrome.debugger.onDetach.addListener((source, reason) => {
      if (source.tabId === undefined) return;
      this.#lost.get(source.tabId)?.abort(detachedError(source.tabId, reason));
      this.#drop(source.tabId);
    });
    // Disconnecting always calls chrome.debugger.detach, which rejects when the user or the
    // browser already detached. That rejection is expected.
    window.addEventListener("unhandledrejection", (event) => {
      if (/not attached|No tab with given id/i.test(String(event.reason?.message))) {
        event.preventDefault();
      }
    });
  }

  /**
   * The tab's page, attaching first if needed. Stop detaches every tab, so a stopped tool must not
   * attach again: nothing would detach it.
   */
  async page(tabId: number, signal: AbortSignal): Promise<Page> {
    signal.throwIfAborted();
    let browser = this.#browsers.get(tabId);
    if (!browser) {
      browser = ExtensionTransport.connectTab(tabId).then((transport) =>
        connect({ transport, defaultViewport: null }),
      );
      this.#browsers.set(tabId, browser);
      this.#lost.set(tabId, new AbortController());
      browser.then(
        () => this.#changed(),
        () => {
          this.#browsers.delete(tabId);
          this.#lost.delete(tabId);
        },
      );
    }
    const [page] = await (await browser).pages();
    if (!page) throw new Error(`Tab ${tabId} exposes no page to control`);
    return page;
  }

  /**
   * Aborted with the reason when Chrome detaches from the tab. Tools pass it on, because Puppeteer
   * would otherwise keep retrying an action on the detached tab until its own timeout.
   */
  lost(tabId: number): AbortSignal {
    return (
      this.#lost.get(tabId)?.signal ?? AbortSignal.abort(detachedError(tabId, "target_closed"))
    );
  }

  /** Detach from every tab. Tools re-attach on demand. */
  detachAll(): void {
    for (const tabId of this.#browsers.keys()) this.#drop(tabId);
  }

  #drop(tabId: number) {
    const browser = this.#browsers.get(tabId);
    if (!browser) return;
    this.#browsers.delete(tabId);
    this.#lost.delete(tabId);
    void browser.then((connected) => connected.disconnect()).catch(() => {});
    this.#changed();
  }

  #changed() {
    this.#onChange([...this.#browsers.keys()]);
  }
}
