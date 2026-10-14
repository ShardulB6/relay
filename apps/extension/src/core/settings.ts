import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import { storage } from "@wxt-dev/storage";
import { atom } from "jotai";

import { storageAtom } from "./storage.ts";

export interface Settings {
  /** URL of the Relay proxy worker. Empty = call provider APIs directly. */
  proxyUrl: string;
  /** The worker's `RELAY_TOKEN` secret. */
  proxyToken: string;
  model?: { provider: string; id: string };
  thinkingLevel: ThinkingLevel;
  /** Plugin ids that should not be loaded. Takes effect on reload. */
  disabledPlugins: string[];
}

export const settingsItem = storage.defineItem<Settings>("local:relay:settings", {
  fallback: {
    proxyUrl: "",
    proxyToken: "",
    thinkingLevel: "medium",
    disabledPlugins: [],
  },
});

export const settingsAtom = storageAtom(settingsItem);

/** Merge a patch into the settings. */
export const updateSettingsAtom = atom(null, (get, set, patch: Partial<Settings>) =>
  set(settingsAtom, { ...get(settingsAtom), ...patch }),
);
