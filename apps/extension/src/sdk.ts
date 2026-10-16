// Public surface for plugins: `import { definePlugin, defineExtension, defineTool, Type } from "@relay/sdk"`.

export { defineBackgroundPlugin, definePlugin } from "./core/plugin.ts";
export type {
  BackgroundAPI,
  BackgroundPlugin,
  Command,
  HookEventMap,
  HookResultMap,
  RelayAPI,
  RelayEventHandler,
  RelayEventMap,
  RelayEventName,
  RelayPlugin,
  SessionAPI,
  SettingsSection,
  ToolRenderContext,
  ToolView,
  UiAPI,
} from "./core/plugin.ts";
export type { KeyValueStore } from "./core/storage.ts";

// Extensions (tools, prompt sections, hooks) are pi-durable's.
export {
  defineExtension,
  defineTool,
  hook,
  section,
  ToolTask,
  wrapTool,
} from "@earendil-works/pi-durable";
export type { Extension, ToolExecutionResult, ToolRegistration } from "@earendil-works/pi-durable";

// Tool parameter schemas (TypeBox) from pi.
export { Type } from "@earendil-works/pi-ai";
export type { Model, Static } from "@earendil-works/pi-ai";
