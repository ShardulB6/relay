import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels, type Models, type MutableModels } from "@earendil-works/pi-ai";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { storage } from "@wxt-dev/storage";
import { createStore, type Store } from "jotai";

import { StoredCredentials } from "./credentials.ts";
import { openConversationStorage } from "./durable/open.ts";
import { Emitter } from "./events.ts";
import { PluginHost } from "./host.ts";
import type { RelayPlugin, UiAPI } from "./plugin.ts";
import { registerProviders } from "./providers/index.ts";
import { ProxyClient } from "./proxy.ts";
import { AgentSession, coreExtension } from "./session.ts";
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
  /** Runs and stores conversations. */
  harness: Harness;
  session: AgentSession;
  ui: UiBridge;
  /** Stable id of this installation; some providers want one when signing in. */
  deviceId: string;
}

/** `models` with every model request, the agent's and compaction's, sent through `fetch`. */
function withFetch(models: Models, fetch: typeof globalThis.fetch): Models {
  return new Proxy(models, {
    get(target, key) {
      if (key === "streamSimple" || key === "completeSimple") {
        const request = target[key].bind(target);
        return (...[model, context, options]: Parameters<typeof request>) =>
          request(model, context, { ...options, fetch });
      }
      const value: unknown = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/** Build the object graph and load plugins. The UI renders from the returned app. */
export async function createApp(plugins: RelayPlugin[]): Promise<RelayApp> {
  // First, so a second window's panel stops before plugins start.
  const conversations = await openConversationStorage();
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
  const registry = createRegistry();
  registry.install(coreExtension);

  // The host hands `session` to plugins lazily because the session needs the host first.
  const sessionRef: { current?: AgentSession } = {};
  const host = new PluginHost({
    registry,
    models,
    fetch: proxy.fetch,
    ui,
    session: () => {
      if (!sessionRef.current) throw new Error("relay.session is not available during setup()");
      return sessionRef.current;
    },
  });
  await host.load(plugins, store.get(settingsAtom).disabledPlugins);
  proxy.start();

  const harness = await Harness.open(
    conversations,
    {
      models: withFetch(models, proxy.fetch),
      registry,
      // Browser actions must not interleave.
      settings: { toolExecution: "sequential" },
      onReport: (error) => console.error("[relay]", error),
    },
    BACKGROUND_CONTEXT,
  );
  const session = new AgentSession({ harness, host, models, store });
  sessionRef.current = session;
  await session.start();
  return { store, proxy, credentials, models, host, harness, session, ui, deviceId };
}
