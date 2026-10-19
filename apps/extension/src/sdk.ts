// Public surface for plugins: `import { definePlugin, defineTool, Type } from "@relay/sdk"`.

export { defineBackgroundPlugin, definePlugin, defineTool } from "./core/plugin.ts";
export type {
  BackgroundAPI,
  BackgroundPlugin,
  RelayAPI,
  RelayEventHandler,
  RelayEventName,
  RelayEvents,
  RelayPlugin,
  SettingsPage,
  Tool,
} from "./core/plugin.ts";
export type { KeyValueStore } from "./core/storage.ts";

// Tool parameter schemas (TypeBox) and content types from pi.
export { Type } from "@earendil-works/pi-ai";
export type { ImageContent, Static, TSchema } from "@earendil-works/pi-ai";
