import { settingsItem } from "./core/settings.ts";
import { chromeStore } from "./core/storage.ts";
import { backgroundPlugins } from "./plugins/background.ts";

// The agent lives in the side panel; the service worker opens it and runs plugins' background
// halves.
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(console.error);

// Set up synchronously, so listeners exist before the event that woke the worker is dispatched.
for (const plugin of backgroundPlugins) {
  try {
    plugin.setup({
      enabled: async () => !(await settingsItem.getValue()).disabledPlugins.includes(plugin.id),
      storage: chromeStore(`plugin:${plugin.id}`),
    });
  } catch (error) {
    console.error(`[relay] background of plugin "${plugin.id}" failed to load`, error);
  }
}
