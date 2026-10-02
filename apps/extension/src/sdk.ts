// Public surface for plugins: `import { definePlugin, Type, html } from "@relay/sdk"`.

export { definePlugin } from "./core/plugin.ts";
export type {
  Command,
  HookEventMap,
  HookResultMap,
  PromptSection,
  RelayAPI,
  RelayEventHandler,
  RelayEventMap,
  RelayEventName,
  RelayPlugin,
  ScriptApi,
  SessionAPI,
  SettingsSection,
  ToolRenderContext,
  ToolRenderer,
  UiAPI,
} from "./core/plugin.ts";
export type { KeyValueStore } from "./core/storage.ts";

// Tool parameter schemas (TypeBox) and provider building blocks from pi.
export { createProvider, Type } from "@earendil-works/pi-ai";
export type { Model, Provider, Static } from "@earendil-works/pi-ai";
export type { AgentMessage, AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";

// Templates for tool renderers and settings sections.
export { html, nothing } from "lit";
