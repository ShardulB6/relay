import type {
  AgentEvent,
  ConversationId,
  Extension,
  NestedToolSlot,
} from "@earendil-works/pi-durable";
import type { Api, ImageContent, Model, Models, TextContent } from "@earendil-works/pi-ai";
import type { ReactNode } from "react";

import type { KeyValueStore } from "./storage.ts";

type MaybePromise<T> = T | Promise<T>;

/**
 * A Relay plugin. The core is the durable agent (pi-durable), model providers, settings and the
 * chat view; everything else is a plugin. Browser control uses the same API that user plugins get.
 */
export interface RelayPlugin {
  /** Stable unique id, e.g. "browser". Also namespaces the plugin's storage. */
  id: string;
  name: string;
  description?: string;
  /** Called once when the side panel starts, before the conversation opens. */
  setup(relay: RelayAPI): MaybePromise<void>;
}

/** Identity helper that gives plugin modules type checking. */
export function definePlugin(plugin: RelayPlugin): RelayPlugin {
  return plugin;
}

/**
 * The service-worker half of a plugin, default-exported from its `background.ts`. Use it for
 * work that must happen while the side panel is closed, such as cleaning up after the panel
 * or reacting to browser events.
 */
export interface BackgroundPlugin {
  /** The same id as the plugin's side-panel half. */
  id: string;
  /**
   * Called each time the service worker starts, whether or not the plugin is enabled. Add
   * chrome.* event listeners synchronously in here, so the event that woke the worker reaches
   * them.
   */
  setup(relay: BackgroundAPI): void;
}

export interface BackgroundAPI {
  /** Whether the user has the plugin enabled in settings. */
  enabled(): Promise<boolean>;
  /** The plugin's storage, shared with its side-panel half. */
  readonly storage: KeyValueStore;
}

/** Identity helper that gives background modules type checking. */
export function defineBackgroundPlugin(plugin: BackgroundPlugin): BackgroundPlugin {
  return plugin;
}

// ---------------------------------------------------------------------------------------------
// Events

/** Events of the open conversation that only notify: pi-durable's agent events. */
export type AgentEventMap = { [E in AgentEvent as E["type"]]: E };

/**
 * Events whose handlers may return a value that changes what happens next. To change what the
 * model sees or what tools do, add hooks to an extension instead (see `registerExtension`).
 */
export interface HookEventMap {
  /** A conversation was opened: when the side panel started, or a new one was begun. */
  conversation_start: { reason: "startup" | "new" };
  /** The user submitted text. Return `{ text }` to rewrite it or `{ handled: true }` to consume it. */
  input: { text: string };
  /** A prompt is about to be sent. Return `{ context }` to add information for the model. */
  before_agent_start: { prompt: string };
}

export interface HookResultMap {
  conversation_start: void;
  input: { text?: string; handled?: boolean };
  before_agent_start: { context?: string };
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

export interface ToolRenderContext {
  args: unknown;
  /** Absent while the tool is still running. */
  result?: { content: (TextContent | ImageContent)[]; details?: unknown };
  isError: boolean;
  isRunning: boolean;
  /** While running: output the tool has reported so far. */
  output?: string;
  /** While running: the calls the tool is making to other tools, such as a script's. */
  nested: readonly NestedToolSlot[];
}

/** How a tool's calls look in the transcript. */
export interface ToolView {
  /** Shown instead of the tool's name. */
  label?: string;
  /**
   * Renders the details of a call. Called while the transcript renders, so return an element of
   * your own component if you need hooks.
   */
  render?(context: ToolRenderContext): ReactNode;
}

export interface SettingsSection {
  id: string;
  title: string;
  render(): ReactNode;
}

// ---------------------------------------------------------------------------------------------
// API handed to plugins

export interface SessionAPI {
  /** The open conversation. Conversations are stored durably; see pi-durable. */
  readonly conversationId: ConversationId;
  readonly isRunning: boolean;
  readonly model: Model<Api> | undefined;
  /**
   * Send a user message; resolves once it is stored, not when it is answered. Steers the agent if
   * it is already running. Images are refused when the selected model does not accept image input
   * (see `Model.input`).
   */
  prompt(text: string, images?: ImageContent[]): Promise<void>;
  abort(): Promise<void>;
  /** Begin a new conversation. */
  reset(): Promise<void>;
  setModel(provider: string, id: string): Promise<void>;
}

export interface UiAPI {
  notify(message: string, level?: "info" | "error"): void;
  openSettings(): void;
  /** Ask the chat view to re-render, e.g. after plugin state used by a renderer changed. */
  refresh(): void;
}

export interface RelayAPI {
  /** Subscribe to agent events and hooks. */
  on<E extends RelayEventName>(event: E, handler: RelayEventHandler<E>): void;
  /**
   * Install a pi-durable extension: tools, system prompt sections, and hooks on model requests
   * and tool calls. It applies to every conversation, from the next model request on.
   */
  registerExtension(extension: Extension): void;
  /** Add a `/name` command to the composer. */
  registerCommand(name: string, command: Command): void;
  /** Customize how a tool's calls are shown in the transcript. */
  registerToolView(toolName: string, view: ToolView): void;
  /** Add a section to the settings view. */
  registerSettingsSection(section: SettingsSection): void;

  readonly session: SessionAPI;
  readonly ui: UiAPI;
  /** The pi-ai model collection: providers, models, auth. Providers are fixed by Relay. */
  readonly models: Models;
  /** Persistent storage private to this plugin. */
  readonly storage: KeyValueStore;
  /** `fetch` that goes through the Relay Proxy app when it is enabled. */
  readonly fetch: typeof fetch;
}
