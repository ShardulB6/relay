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
