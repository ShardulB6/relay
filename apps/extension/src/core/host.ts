import type { AgentEvent, AgentMessage, AgentTool } from "@earendil-works/pi-agent-core";
import type { MutableModels } from "@earendil-works/pi-ai";

import type {
  Command,
  HookEventMap,
  HookResultMap,
  PromptSection,
  RelayAPI,
  RelayEventName,
  RelayPlugin,
  ScriptApi,
  SessionAPI,
  SettingsSection,
  ToolRenderer,
  UiAPI,
} from "./plugin.ts";
import type { KeyValueStore } from "./storage.ts";

export interface HostDependencies {
  models: MutableModels;
  fetch: typeof fetch;
  ui: UiAPI;
  /** Resolved lazily: the session is created after the host. */
  session: () => SessionAPI;
  storageFor: (pluginId: string) => KeyValueStore;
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
  // oxlint-disable-next-line typescript/no-explicit-any
  readonly tools: AgentTool<any>[] = [];
  readonly commands = new Map<string, Command>();
  readonly promptSections: PromptSection[] = [];
  readonly scriptApis: ScriptApi[] = [];
  readonly toolRenderers = new Map<string, ToolRenderer>();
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
      registerTool: (tool) => void this.tools.push(tool),
      registerCommand: (name, command) => void this.commands.set(name.replace(/^\//, ""), command),
      registerProvider: (provider) => deps.models.setProvider(provider),
      registerPromptSection: (section) => void this.promptSections.push(section),
      registerScriptApi: (api) => void this.scriptApis.push(api),
      registerToolRenderer: (toolName, renderer) => void this.toolRenderers.set(toolName, renderer),
      registerSettingsSection: (section) => void this.settingsSections.push(section),
      get session() {
        return deps.session();
      },
      ui: deps.ui,
      scriptApis: this.scriptApis,
      models: deps.models,
      storage: deps.storageFor(plugin.id),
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

  /** Forward an agent lifecycle event to subscribers. */
  notify(event: AgentEvent): Promise<void> {
    return this.#run(event.type, event);
  }

  sessionStart(reason: HookEventMap["session_start"]["reason"]): Promise<void> {
    return this.#run("session_start", { reason });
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

  async context(messages: AgentMessage[]): Promise<AgentMessage[]> {
    // Handlers share one event object, so each sees the previous handler's output.
    const event = { messages };
    await this.#run<HookResultMap["context"]>("context", event, (result) => {
      if (result.messages) event.messages = result.messages;
    });
    return event.messages;
  }

  async toolCall(event: HookEventMap["tool_call"]): Promise<HookResultMap["tool_call"]> {
    let decision: HookResultMap["tool_call"] = {};
    await this.#run<HookResultMap["tool_call"]>("tool_call", event, (result) => {
      if (!result.block) return;
      decision = result;
      return true;
    });
    return decision;
  }

  async toolResult(event: HookEventMap["tool_result"]): Promise<HookResultMap["tool_result"]> {
    let patch: HookResultMap["tool_result"] = {};
    await this.#run<HookResultMap["tool_result"]>("tool_result", event, (result) => {
      patch = { ...patch, ...result };
    });
    return patch;
  }

  /** The base prompt followed by plugin sections in `order`. */
  async systemPrompt(base: string): Promise<string> {
    const sections = [...this.promptSections].sort((a, b) => (a.order ?? 100) - (b.order ?? 100));
    const parts = [base];
    for (const section of sections) {
      const content =
        typeof section.content === "function" ? await section.content() : section.content;
      if (content.trim()) parts.push(content.trim());
    }
    return parts.join("\n\n");
  }
}
