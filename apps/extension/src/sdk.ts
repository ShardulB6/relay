// Public surface for plugins: `import { definePlugin, Type } from "@relay/sdk"`.

export { defineBackgroundPlugin, definePlugin } from "./core/plugin.ts";
export type {
  BackgroundAPI,
  BackgroundPlugin,
  Command,
  HookEventMap,
  HookResultMap,
  PromptSection,
  RelayAPI,
  RelayEventHandler,
  RelayEventMap,
  RelayEventName,
  RelayPlugin,
  SessionAPI,
  SettingsSection,
  ToolRenderContext,
  ToolRenderer,
  UiAPI,
} from "./core/plugin.ts";
export type { KeyValueStore } from "./core/storage.ts";

// Tool parameter schemas (TypeBox) from pi.
export { Type } from "@earendil-works/pi-ai";
export type { Model, Static } from "@earendil-works/pi-ai";
export type { AgentMessage, AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
