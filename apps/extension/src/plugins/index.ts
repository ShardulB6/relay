import type { RelayPlugin } from "../core/plugin.ts";
import browser from "./browser/index.ts";
import userscripts from "./userscripts/index.tsx";

// User plugins: every `apps/extension/plugins/<name>/index.ts(x)` that default-exports a plugin
// is picked up at build time. See plugins/README.md.
const userModules = import.meta.glob<{ default: RelayPlugin }>("../../plugins/*/index.{ts,tsx}", {
  eager: true,
});

export const plugins: RelayPlugin[] = [
  browser,
  userscripts,
  ...Object.values(userModules).map((module) => module.default),
];
