import { chromeStore } from "./core/storage.ts";
import { UserScriptManager, errorText } from "./plugins/userscripts/manager.ts";
import { USERSCRIPTS_MESSAGE, type UserScriptsRequest } from "./plugins/userscripts/protocol.ts";

// The agent lives in the side panel; the service worker opens it and cleans up after it.
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(console.error);

// A side panel reports which tabs it is debugging. If it closes while attached, nothing else
// would detach them and the "started debugging this browser" banner would stay.
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "relay-panel") return;
  let attached: number[] = [];
  port.onMessage.addListener((message: { attached?: number[] }) => {
    attached = message.attached ?? [];
  });
  port.onDisconnect.addListener(() => {
    for (const tabId of attached) chrome.debugger.detach({ tabId }).catch(() => {});
  });
});

// Native registrations run on future visits even when Relay's side panel is closed.
const userscripts = new UserScriptManager(chromeStore("plugin:userscripts"), chromeStore("relay"));
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== USERSCRIPTS_MESSAGE) return;
  // User scripts and web pages must never reach this management API.
  if (sender.id !== chrome.runtime.id || !sender.url?.startsWith(chrome.runtime.getURL(""))) {
    sendResponse({ ok: false, error: "Userscripts can only be managed from Relay." });
    return;
  }
  userscripts.handle(message as UserScriptsRequest).then(
    (value) => sendResponse({ ok: true, value }),
    (error: unknown) => sendResponse({ ok: false, error: errorText(error) }),
  );
  return true;
});

// Registrations are reconciled whenever the worker starts (which covers install, update and
// browser startup) and whenever site access or the plugin's enabled state changes.
const syncUserScripts = () => {
  void userscripts.handle({ type: USERSCRIPTS_MESSAGE, method: "sync" }).catch(console.error);
};
chrome.permissions.onAdded.addListener(syncUserScripts);
chrome.permissions.onRemoved.addListener(syncUserScripts);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && "relay:settings" in changes) syncUserScripts();
});
syncUserScripts();
