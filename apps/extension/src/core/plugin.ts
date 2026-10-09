import type {
  AgentEvent,
  AgentMessage,
  AgentTool,
  AgentToolResult,
} from "@earendil-works/pi-agent-core";
import type {
  Api,
  ImageContent,
  Model,
  MutableModels,
  Provider,
  TextContent,
} from "@earendil-works/pi-ai";
import { Tool, toolError } from "@opencode/codemode";
import { Effect } from "effect";
import type { ReactNode } from "react";

import type { KeyValueStore } from "./storage.ts";

type MaybePromise<T> = T | Promise<T>;

/**
 * A Relay plugin. Everything the sidebar does beyond the bare agent loop is a plugin: the
 * browser scripting tool, model providers, session persistence and slash commands all use the
 * same API that user plugins get.
 */
export interface RelayPlugin {
  /** Stable unique id, e.g. "notes". Also namespaces the plugin's storage. */
  id: string;
  name: string;
  description?: string;
  /** Called once when the side panel starts, before the session begins. */
  setup(relay: RelayAPI): MaybePromise<void>;
}

/** Identity helper that gives plugin modules type checking. */
export function definePlugin(plugin: RelayPlugin): RelayPlugin {
  return plugin;
}

// ---------------------------------------------------------------------------------------------
// Events

/** Events that only notify. */
export type AgentEventMap = { [E in AgentEvent as E["type"]]: E };

/** Events whose handlers may return a value that changes what happens next. */
export interface HookEventMap {
  /** A session began: when the side panel opened, or after `/new`. */
  session_start: { reason: "startup" | "new" };
  /** The user submitted text. Return `{ text }` to rewrite it or `{ handled: true }` to consume it. */
  input: { text: string };
  /** A prompt is about to run. Return `{ context }` to add information for the model. */
  before_agent_start: { prompt: string };
  /** Before each model request. Return `{ messages }` to send a different transcript. */
  context: { messages: AgentMessage[] };
  /** Before a tool runs. Return `{ block: true, reason }` to refuse the call. */
  tool_call: { toolCallId: string; toolName: string; args: unknown };
  /** After a tool ran. Return fields to override in its result. */
  tool_result: {
    toolCallId: string;
    toolName: string;
    args: unknown;
    result: AgentToolResult<unknown>;
    isError: boolean;
  };
}

export interface HookResultMap {
  session_start: void;
  input: { text?: string; handled?: boolean };
  before_agent_start: { context?: string };
  context: { messages?: AgentMessage[] };
  tool_call: { block?: boolean; reason?: string };
  tool_result: {
    content?: (TextContent | ImageContent)[];
    details?: unknown;
    isError?: boolean;
  };
}

export type RelayEventMap = AgentEventMap & HookEventMap;
export type RelayEventName = keyof RelayEventMap;

export type RelayEventHandler<E extends RelayEventName> = (
  event: RelayEventMap[E],
) => MaybePromise<(E extends keyof HookResultMap ? HookResultMap[E] : void) | void>;

// ---------------------------------------------------------------------------------------------
// Registrations

export interface Command {
  description: string;
  /** `args` is the text after the command name. */
  handler(args: string): MaybePromise<void>;
}

export interface PromptSection {
  id: string;
  /** Lower sorts first. Default 100. */
  order?: number;
  content: string | (() => MaybePromise<string>);
}

/**
 * Tools that model-written scripts call as `tools.<name>.<tool>(input)`. They run in the side
 * panel with chrome.* access. Inputs and results cross into the script as JSON, so declare them
 * with Effect schemas: inputs are validated, and the model sees the signatures generated from them.
 */
export interface ScriptApi {
  name: string;
  /** Shown to the model above the tool signatures: what the API is for. */
  description: string;
  tools: Record<string, Tool.Tool>;
}

type ScriptToolOptions<I extends Tool.SchemaType, O extends Tool.SchemaType | undefined> = Omit<
  Tool.Options<I, O>,
  "execute"
> & {
  execute: (
    input: Parameters<Tool.Options<I, O>["execute"]>[0],
  ) => Promise<Effect.Success<ReturnType<Tool.Options<I, O>["execute"]>>>;
};

/** `Tool.make` with an async `execute`; a thrown error reaches the script with its message. */
export function scriptTool<
  I extends Tool.SchemaType,
  const O extends Tool.SchemaType | undefined = undefined,
>({ execute, ...options }: ScriptToolOptions<I, O>): Tool.Tool {
  return Tool.make<I, O>({
    ...options,
    execute: (input) =>
      Effect.tryPromise({
        try: () => execute(input),
        catch: (error) => toolError(error instanceof Error ? error.message : String(error)),
      }),
  });
}

export interface ToolRenderContext {
  args: unknown;
  /** Absent while the tool is still running. */
  result?: AgentToolResult<unknown>;
  isError: boolean;
  isRunning: boolean;
}

/**
 * Renders the details of a tool call in the transcript. Called while the transcript renders,
 * so return an element of your own component if you need hooks.
 */
export type ToolRenderer = (context: ToolRenderContext) => ReactNode;

export interface SettingsSection {
  id: string;
  title: string;
  render(): ReactNode;
}

// ---------------------------------------------------------------------------------------------
// API handed to plugins

export interface SessionAPI {
  readonly messages: readonly AgentMessage[];
  readonly isRunning: boolean;
  readonly model: Model<Api> | undefined;
  /**
   * Send a user message; steers the agent if it is already running. Images are refused when
   * the selected model does not accept image input (see `Model.input`).
   */
  prompt(text: string, images?: ImageContent[]): Promise<void>;
  abort(): void;
  /** Start a fresh session. */
  reset(): Promise<void>;
  /** Replace the transcript, e.g. with a saved session. */
  restore(messages: AgentMessage[]): Promise<void>;
  setModel(provider: string, id: string): Promise<void>;
}

export interface UiAPI {
  notify(message: string, level?: "info" | "error"): void;
  openSettings(): void;
  /** Ask the chat view to re-render, e.g. after plugin state used by a renderer changed. */
  refresh(): void;
}

export interface RelayAPI {
  /** Subscribe to agent lifecycle events and hooks. */
  on<E extends RelayEventName>(event: E, handler: RelayEventHandler<E>): void;
  /** Add a tool the model can call. */
  // Tools are generic over their schema; `any` lets differently-typed tools share one registry.
  // oxlint-disable-next-line typescript/no-explicit-any
  registerTool(tool: AgentTool<any>): void;
  /** Add a `/name` command to the composer. */
  registerCommand(name: string, command: Command): void;
  /** Add a model provider (see `createProvider` in pi-ai). */
  registerProvider(provider: Provider): void;
  /** Contribute text to the system prompt. */
  registerPromptSection(section: PromptSection): void;
  /** Expose host tools to model-written scripts as `tools.<name>.*`. */
  registerScriptApi(api: ScriptApi): void;
  /** Customize how a tool call is shown in the transcript. */
  registerToolRenderer(toolName: string, renderer: ToolRenderer): void;
  /** Add a section to the settings view. */
  registerSettingsSection(section: SettingsSection): void;

  readonly session: SessionAPI;
  readonly ui: UiAPI;
  /** Every registered script API, including those of other plugins. */
  readonly scriptApis: readonly ScriptApi[];
  /** The pi-ai model collection: providers, models, auth. */
  readonly models: MutableModels;
  /** Persistent storage private to this plugin. */
  readonly storage: KeyValueStore;
  /** `fetch` that goes through the Relay Proxy app when it is enabled. */
  readonly fetch: typeof fetch;
}
