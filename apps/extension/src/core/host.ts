import {
  defineExtension,
  section,
  type AgentEvent,
  type Registry,
} from "@earendil-works/pi-durable";

import type {
  RelayAPI,
  RelayEventHandler,
  RelayEventName,
  RelayEvents,
  RelayPlugin,
  SettingsPage,
  Tool,
} from "./plugin.ts";
import { chromeStore } from "./storage.ts";
import { toPiTool } from "./tools.ts";

export interface HostDependencies {
  /** Where plugins' tools and prompt sections are installed. */
  registry: Registry;
  fetch: typeof fetch;
  /** Report a plugin failure to the user. */
  notify(message: string): void;
}

export interface LoadedPlugin {
  plugin: RelayPlugin;
  enabled: boolean;
  /** Set when `setup` threw. */
  error?: string;
  settings?: SettingsPage;
}

interface Handler {
  pluginId: string;
  // Handlers for different events have different signatures; the map key keeps them apart.
  run: (event: never) => unknown;
}

/** Loads plugins, installs what they register, and runs their event handlers. */
export class PluginHost {
  readonly plugins: LoadedPlugin[] = [];
  #handlers = new Map<RelayEventName, Handler[]>();
  #deps: HostDependencies;

  constructor(deps: HostDependencies) {
    this.#deps = deps;
  }

  async load(plugins: RelayPlugin[], disabled: readonly string[]): Promise<void> {
    for (const plugin of plugins) {
      const loaded: LoadedPlugin = { plugin, enabled: !disabled.includes(plugin.id) };
      this.plugins.push(loaded);
      if (loaded.enabled) await this.#setup(loaded);
    }
  }

  /** Run a plugin's setup; what it registered takes effect only if setup succeeds. */
  async #setup(loaded: LoadedPlugin) {
    const { plugin } = loaded;
    const tools: Tool[] = [];
    const prompts: string[] = [];
    let settings: SettingsPage | undefined;
    const handlers: [RelayEventName, Handler][] = [];
    const api: RelayAPI = {
      registerTool: (tool) => void tools.push(tool as unknown as Tool),
      registerPromptSection: (text) => void prompts.push(text),
      registerSettingsPage: (render) => {
        if (settings) throw new Error("A plugin has at most one settings page.");
        settings = render;
      },
      on: <E extends RelayEventName>(event: E, handler: RelayEventHandler<E>) =>
        void handlers.push([event, { pluginId: plugin.id, run: handler as Handler["run"] }]),
      storage: chromeStore(`plugin:${plugin.id}`),
      fetch: this.#deps.fetch,
    };
    try {
      await plugin.setup(api);
    } catch (error) {
      loaded.error = error instanceof Error ? error.message : String(error);
      console.error(`[relay] plugin "${plugin.id}" failed to load`, error);
      return;
    }
    this.#deps.registry.install(
      defineExtension({
        name: plugin.id,
        tools: tools.map(toPiTool),
        sections: prompts.map((text, index) =>
          section(`${plugin.id}-${index}`, () => text, { tag: false }),
        ),
      }),
    );
    if (settings) loaded.settings = settings;
    for (const [event, handler] of handlers) {
      this.#handlers.set(event, [...(this.#handlers.get(event) ?? []), handler]);
    }
  }

  /** Run every handler for an event in load order; a failing plugin never stops the rest. */
  async #run<E extends RelayEventName>(
    name: E,
    event: RelayEvents[E]["event"],
    onResult?: (result: RelayEvents[E]["result"]) => void,
  ) {
    for (const handler of this.#handlers.get(name) ?? []) {
      try {
        const result = (await handler.run(event as never)) as RelayEvents[E]["result"] | undefined;
        if (result !== undefined) onResult?.(result);
      } catch (error) {
        console.error(`[relay] plugin "${handler.pluginId}" failed handling ${name}`, error);
        this.#deps.notify(
          `Plugin "${handler.pluginId}" failed handling ${name}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }

  /** Pass on the agent events plugins can handle. */
  async notify(event: AgentEvent): Promise<void> {
    if (event.type === "run_end") await this.#run("run_end", {});
  }

  /** Context plugins add to a message before it is sent. */
  async beforeAgentStart(prompt: string): Promise<string[]> {
    const context: string[] = [];
    await this.#run("before_agent_start", { prompt }, (result) => {
      if (result?.context) context.push(result.context);
    });
    return context;
  }
}
