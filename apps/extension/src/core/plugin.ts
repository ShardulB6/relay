import type { Schema, Static } from "@earendil-works/pi-schema";
import type { ReactNode } from "react";

import type { KeyValueStore } from "./storage.ts";

type MaybePromise<T> = T | Promise<T>;

/**
 * A Relay plugin adds tools for the agent. The core is the durable agent (pi-durable, with its
 * code mode), model providers, settings and the chat view; browser control is a plugin too.
 */
export interface RelayPlugin {
  /**
   * Stable unique id, e.g. "browser": lowercase letters, digits, "-" and "_", starting with a
   * letter. Also namespaces the plugin's storage.
   */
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
  /** Call `callback` when the user turns the plugin on or off. */
  onEnabledChange(callback: (enabled: boolean) => void): void;
  /** The plugin's storage, shared with its side-panel half. */
  readonly storage: KeyValueStore;
}

/** Identity helper that gives background modules type checking. */
export function defineBackgroundPlugin(plugin: BackgroundPlugin): BackgroundPlugin {
  return plugin;
}

/** A tool the agent can use. */
export interface Tool<P extends Schema = Schema> {
  /** Unique across plugins, e.g. "page_click". */
  name: string;
  description: string;
  parameters: P;
  /** The type of what `execute` returns, shown to scripts. */
  returns?: Schema;
  /**
   * Who may call the tool: the model directly, scripts the model writes (`tools.<name>(args)`),
   * or both (the default).
   */
  callers?: readonly ("model" | "scripts")[];
  /**
   * Do the work and return the result: a string is text, an image block is an image, anything
   * else is sent as JSON (scripts get the value itself). Throw to fail; the agent sees the error.
   */
  execute(args: Static<P>, options: ToolOptions): Promise<unknown>;
}

export interface ToolOptions {
  signal: AbortSignal;
  /** The files the user attached to the conversation the tool runs in. */
  files: AttachedFiles;
  /**
   * Ask the user a question in the message box and wait for the answer, for a decision the tool
   * must not make alone, such as approving an action. Resolves to the labels of the options the
   * user picked, or to what they wrote instead; empty when they dismissed it. Rejects when the
   * tool is stopped.
   */
  ask: (question: UserQuestion) => Promise<string[]>;
}

/** A question for the user, shown with the same controls as the agent's own questions. */
export interface UserQuestion {
  /** A label of at most a few words, e.g. "Approve". */
  header: string;
  /** The full question, ending with a question mark. */
  question: string;
  /** 2–4 choices, or none when the user must type the answer. */
  options: { label: string; description?: string }[];
  multiSelect?: boolean;
  /** Shown as is below the question, such as code the user should check before answering. */
  detail?: string;
}

/** The answers that let a tool go ahead with an action, or not. */
export const ALLOW = "Allow";
export const DENY = "Don't allow";

/**
 * The error a tool fails with when the user did not allow its action, with what they wrote
 * instead, if anything.
 */
export function notAllowedError(answer: readonly string[]): Error {
  const said = answer.filter((text) => text !== DENY).join("; ");
  return new Error(
    `The user did not allow this${said ? ` and said: "${said}"` : ""}. Nothing was done. Do not try to do it another way; ask the user what they want instead.`,
  );
}

/** Ask the user to allow an action, once. Fails with `notAllowedError` unless they do. */
export async function confirmAction(
  ask: ToolOptions["ask"],
  question: Omit<UserQuestion, "options" | "multiSelect">,
): Promise<void> {
  const answer = await ask({ ...question, options: [{ label: ALLOW }, { label: DENY }] });
  if (!answer.includes(ALLOW)) throw notAllowedError(answer);
}

/** Files the user attached to a conversation, by name. */
export interface AttachedFiles {
  names(): Promise<string[]>;
  get(name: string): Promise<File | undefined>;
}

/** Identity helper that infers `execute`'s argument types from `parameters`. */
export function defineTool<P extends Schema>(tool: Tool<P>): Tool<P> {
  return tool;
}

/** A tool only scripts call, so one script can chain many of them. */
export function scriptTool<P extends Schema>(tool: Omit<Tool<P>, "callers">): Tool<P> {
  return defineTool({ ...tool, callers: ["scripts"] });
}

/**
 * A plugin's settings page, opened from its entry in the settings view. Rendered as a React
 * component, so it may use hooks.
 */
export type SettingsPage = () => ReactNode;

/** Events a plugin can handle, with what its handler may return. */
export interface RelayEvents {
  /** A message is about to be sent. Return `{ context }` to tell the model something with it. */
  before_agent_start: { event: { prompt: string }; result: { context?: string } };
  /** The agent finished working on the user's messages. */
  run_end: { event: Record<string, never>; result: void };
}

export type RelayEventName = keyof RelayEvents;

export type RelayEventHandler<E extends RelayEventName> = (
  event: RelayEvents[E]["event"],
) => MaybePromise<RelayEvents[E]["result"] | void>;

export interface RelayAPI {
  /** Give the agent a tool. */
  registerTool<P extends Schema>(tool: Tool<P>): void;
  /** Add guidance to the system prompt, after the core's own. */
  registerPromptSection(text: string): void;
  /**
   * Give the plugin a settings page, for letting the user see and manage what it keeps. A
   * plugin has at most one.
   */
  registerSettingsPage(render: SettingsPage): void;
  /** Handle an event. */
  on<E extends RelayEventName>(event: E, handler: RelayEventHandler<E>): void;
  /** Persistent storage private to this plugin. */
  readonly storage: KeyValueStore;
}
