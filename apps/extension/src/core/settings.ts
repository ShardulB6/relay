import type { ThinkingLevel } from "@earendil-works/pi-agent-core";

import { Emitter } from "./events.ts";
import type { KeyValueStore } from "./storage.ts";

export interface Settings {
  /** Base URL of the Relay Proxy app. */
  proxyUrl: string;
  /** Route provider requests through the proxy. Off = call provider APIs directly. */
  useProxy: boolean;
  model?: { provider: string; id: string };
  thinkingLevel: ThinkingLevel;
  /** Plugin ids that should not be loaded. Takes effect on reload. */
  disabledPlugins: string[];
}

export const DEFAULT_PROXY_URL = "http://127.0.0.1:19790";

const DEFAULTS: Settings = {
  proxyUrl: DEFAULT_PROXY_URL,
  useProxy: true,
  thinkingLevel: "medium",
  disabledPlugins: [],
};

export class SettingsStore {
  readonly onChange = new Emitter<Settings>();
  #value: Settings = DEFAULTS;
  #store: KeyValueStore;

  constructor(store: KeyValueStore) {
    this.#store = store;
  }

  get value(): Settings {
    return this.#value;
  }

  async load(): Promise<void> {
    this.#value = (await this.#store.get<Settings>("settings")) ?? structuredClone(DEFAULTS);
  }

  async update(patch: Partial<Settings>): Promise<void> {
    this.#value = { ...this.#value, ...patch };
    await this.#store.set("settings", this.#value);
    this.onChange.emit(this.#value);
  }
}
