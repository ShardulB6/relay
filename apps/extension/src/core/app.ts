import { createModels, type MutableModels } from "@earendil-works/pi-ai";
import { storage } from "@wxt-dev/storage";
import { createStore, type Store } from "jotai";

import { StoredCredentials } from "./credentials.ts";
import { Emitter } from "./events.ts";
import { PluginHost } from "./host.ts";
import type { RelayPlugin, UiAPI } from "./plugin.ts";
import { registerProviders } from "./providers/index.ts";
import { ProxyClient } from "./proxy.ts";
import { AgentSession } from "./session.ts";
import { settingsAtom } from "./settings.ts";
import { chromeStore } from "./storage.ts";

const deviceIdItem = storage.defineItem<string>("local:relay:deviceId");

export interface Notice {
  message: string;
  level: "info" | "error";
}

/** What the UI listens to; plugins reach it through `relay.ui`. */
export class UiBridge implements UiAPI {
  readonly onNotice = new Emitter<Notice>();
  readonly onOpenSettings = new Emitter();
  readonly onRefresh = new Emitter();

  notify(message: string, level: Notice["level"] = "info"): void {
    this.onNotice.emit({ message, level });
  }

  openSettings(): void {
    this.onOpenSettings.emit();
  }

  refresh(): void {
    this.onRefresh.emit();
  }
}

export interface RelayApp {
  /** Jotai store holding the settings (`settingsAtom`), kept in sync with extension storage. */
  store: Store;
  proxy: ProxyClient;
  credentials: StoredCredentials;
  models: MutableModels;
  host: PluginHost;
  session: AgentSession;
  ui: UiBridge;
  /** Stable id of this installation; some providers want one when signing in. */
  deviceId: string;
}

/** Build the object graph and load plugins. The UI renders from the returned app. */
export async function createApp(plugins: RelayPlugin[]): Promise<RelayApp> {
  const store = createStore();
  await store.set(settingsAtom.sync);
  let deviceId = await deviceIdItem.getValue();
  if (!deviceId) {
    deviceId = crypto.randomUUID();
    await deviceIdItem.setValue(deviceId);
  }

  const proxy = new ProxyClient(store);
  const credentials = new StoredCredentials(chromeStore("credential"));
  const models = createModels({
    credentials,
    // No process environment or filesystem in a browser: auth comes from stored credentials.
    authContext: { env: async () => undefined, fileExists: async () => false },
  });
  registerProviders(models, proxy.fetch);
  const ui = new UiBridge();

  // The host hands `session` to plugins lazily because the session needs the host first.
  const sessionRef: { current?: AgentSession } = {};
  const host = new PluginHost({
    models,
    fetch: proxy.fetch,
    ui,
    session: () => {
      if (!sessionRef.current) throw new Error("relay.session is not available during setup()");
      return sessionRef.current;
    },
  });
  const session = new AgentSession({ host, models, store, fetch: proxy.fetch });
  sessionRef.current = session;

  await host.load(plugins, store.get(settingsAtom).disabledPlugins);
  proxy.start();
  await session.start();
  return { store, proxy, credentials, models, host, session, ui, deviceId };
}
