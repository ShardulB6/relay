import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import { storage } from "@wxt-dev/storage";
import { atom } from "jotai";

import { storageAtom } from "./storage.ts";

export interface Settings {
  /** Base URL of the Relay Proxy app. */
  proxyUrl: string;
  /** Route provider requests through the proxy. Off (the default) = call provider APIs directly. */
  useProxy: boolean;
  model?: { provider: string; id: string };
  thinkingLevel: ModelThinkingLevel;
  /** Plugin ids that should not be loaded. Takes effect on reload. */
  disabledPlugins: string[];
}

export const DEFAULT_PROXY_URL = "http://127.0.0.1:19790";

export const settingsItem = storage.defineItem<Settings>("local:relay:settings", {
  fallback: {
    proxyUrl: DEFAULT_PROXY_URL,
    useProxy: false,
    thinkingLevel: "medium",
    disabledPlugins: [],
  },
});

export const settingsAtom = storageAtom(settingsItem);

/** Merge a patch into the settings. */
export const updateSettingsAtom = atom(null, (get, set, patch: Partial<Settings>) =>
  set(settingsAtom, { ...get(settingsAtom), ...patch }),
);
