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
  // SQLite (conversation storage) and QuickJS (the agent's scripts) are WebAssembly.
  content_security_policy: {
    extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'",
  },
  permissions: ["sidePanel", "debugger", "tabs", "storage", "unlimitedStorage", "userScripts"],
  // The optional local proxy app. Supported provider APIs answer CORS, so they need no entry.
  host_permissions: ["http://127.0.0.1/*", "http://localhost/*"],
  // Userscripts run only on sites the user grants, one at a time, in settings.
  optional_host_permissions: ["http://*/*", "https://*/*"],
});
