import type { Models } from "@earendil-works/pi-ai";
import type { AgentEvent, Registry } from "@earendil-works/pi-durable";

import type {
  Command,
  HookEventMap,
  HookResultMap,
  RelayAPI,
  RelayEventName,
  RelayPlugin,
  SessionAPI,
  SettingsSection,
  ToolView,
  UiAPI,
} from "./plugin.ts";
import { chromeStore } from "./storage.ts";

export interface HostDependencies {
  /** Where plugins' pi-durable extensions are installed. */
  registry: Registry;
  models: Models;
  fetch: typeof fetch;
  ui: UiAPI;
  /** Resolved lazily: the session is created after the host. */
  session: () => SessionAPI;
}

export interface LoadedPlugin {
  plugin: RelayPlugin;
  enabled: boolean;
  /** Set when `setup` threw. */
  error?: string;
}

interface Handler {
  pluginId: string;
  // Handlers for different events have different signatures; the map key keeps them apart.
  run: (event: never) => unknown;
}

/** Loads plugins and holds everything they register. */
export class PluginHost {
  readonly plugins: LoadedPlugin[] = [];
  readonly commands = new Map<string, Command>();
  readonly toolViews = new Map<string, ToolView>();
  readonly settingsSections: SettingsSection[] = [];
  #handlers = new Map<RelayEventName, Handler[]>();
  #deps: HostDependencies;

  constructor(deps: HostDependencies) {
    this.#deps = deps;
  }

  async load(plugins: RelayPlugin[], disabled: readonly string[]): Promise<void> {
    for (const plugin of plugins) {
      const loaded: LoadedPlugin = { plugin, enabled: !disabled.includes(plugin.id) };
      this.plugins.push(loaded);
      if (!loaded.enabled) continue;
      try {
        await plugin.setup(this.#apiFor(plugin));
      } catch (error) {
        loaded.error = error instanceof Error ? error.message : String(error);
        console.error(`[relay] plugin "${plugin.id}" failed to load`, error);
      }
    }
  }

  #apiFor(plugin: RelayPlugin): RelayAPI {
    const deps = this.#deps;
    return {
      on: (event, handler) => {
        const handlers = this.#handlers.get(event) ?? [];
        handlers.push({ pluginId: plugin.id, run: handler as Handler["run"] });
        this.#handlers.set(event, handlers);
      },
      registerExtension: (extension) => deps.registry.install(extension),
      registerCommand: (name, command) => void this.commands.set(name.replace(/^\//, ""), command),
      registerToolView: (toolName, view) => void this.toolViews.set(toolName, view),
      registerSettingsSection: (section) => void this.settingsSections.push(section),
      get session() {
        return deps.session();
      },
      ui: deps.ui,
      models: deps.models,
      storage: chromeStore(`plugin:${plugin.id}`),
      fetch: deps.fetch,
    };
  }

  /** Run every handler for an event in registration order; a failing plugin never stops the rest. */
  async #run<R>(name: RelayEventName, event: unknown, onResult?: (result: R) => boolean | void) {
    for (const handler of this.#handlers.get(name) ?? []) {
      try {
        const result = (await handler.run(event as never)) as R | undefined;
        if (result !== undefined && onResult?.(result)) return;
      } catch (error) {
        console.error(`[relay] plugin "${handler.pluginId}" failed handling ${name}`, error);
        this.#deps.ui.notify(
          `Plugin "${handler.pluginId}" failed handling ${name}: ${error instanceof Error ? error.message : String(error)}`,
          "error",
        );
      }
    }
  }

  /** Forward an agent event to subscribers. */
  notify(event: AgentEvent): Promise<void> {
    return this.#run(event.type, event);
  }

  conversationStart(reason: HookEventMap["conversation_start"]["reason"]): Promise<void> {
    return this.#run("conversation_start", { reason });
  }

  async input(text: string): Promise<{ text: string; handled: boolean }> {
    let handled = false;
    await this.#run<HookResultMap["input"]>("input", { text }, (result) => {
      if (result.text !== undefined) text = result.text;
      handled = result.handled === true;
      return handled;
    });
    return { text, handled };
  }

  async beforeAgentStart(prompt: string): Promise<string[]> {
    const context: string[] = [];
    await this.#run<HookResultMap["before_agent_start"]>(
      "before_agent_start",
      { prompt },
      (result) => {
        if (result.context) context.push(result.context);
      },
    );
    return context;
  }
}
