import type { BackgroundPlugin } from "../core/plugin.ts";
import browser from "./browser/background.ts";
import userscripts from "./userscripts/background.ts";

// User plugins may add a `background.ts` next to their `index.ts`. See plugins/README.md.
const userModules = import.meta.glob<{ default: BackgroundPlugin }>(
  "../../plugins/*/background.ts",
  {
    eager: true,
  },
);

export const backgroundPlugins: BackgroundPlugin[] = [
  browser,
  userscripts,
  ...Object.values(userModules).map((module) => module.default),
];
