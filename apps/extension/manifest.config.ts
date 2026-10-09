import { defineManifest } from "@crxjs/vite-plugin";

import pkg from "./package.json" with { type: "json" };

export default defineManifest({
  manifest_version: 3,
  name: "Relay",
  description: "An extensible AI agent in your browser sidebar.",
  version: pkg.version,
  minimum_chrome_version: "138",
  icons: {
    16: "icons/16x16.png",
    32: "icons/32x32.png",
    48: "icons/48x48.png",
    128: "icons/128x128.png",
  },
  action: { default_title: "Open Relay" },
  background: { service_worker: "src/background.ts", type: "module" },
  side_panel: { default_path: "sidepanel.html" },
  // Model-written scripts run here: sandboxed pages may use `new Function`, and they have no
  // access to chrome.* APIs or extension storage (where credentials live).
  sandbox: { pages: ["sandbox.html"] },
  permissions: ["sidePanel", "debugger", "tabs", "storage", "unlimitedStorage", "userScripts"],
  // Only the local proxy app; provider APIs are reached through it.
  host_permissions: ["http://127.0.0.1/*", "http://localhost/*"],
  // Requested from the userscript settings only for the sites a script needs.
  optional_host_permissions: ["http://*/*", "https://*/*"],
});
