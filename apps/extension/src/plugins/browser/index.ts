import { InlineCodemodeSandbox } from "@earendil-works/pi-codemode/portable";
import { defineExtension, section } from "@earendil-works/pi-durable";
import { createCodemodeExtension } from "@earendil-works/pi-durable/codemode";
import quickjsUrl from "quickjs-wasi/quickjs.wasm?url";

import { definePlugin } from "../../core/plugin.ts";
import { LIFELINE_PORT } from "./background.ts";
import { BROWSER_PROMPT } from "./prompt.ts";
import { AttachedTabs } from "./tabs.ts";
import { BROWSER_NAMESPACES, browserTools } from "./tools.ts";
import { codemodeView } from "./view.tsx";

/**
 * Code-mode browser control: instead of one tool per action, the model writes a script that calls
 * browser tools. pi's code mode runs it in a QuickJS sandbox and resumes it after a restart.
 */
export default definePlugin({
  id: "browser",
  name: "Browser scripting",
  description: "Lets the agent control tabs by writing scripts (the codemode tool).",
  setup(relay) {
    // If the side panel closes mid-run, nothing in this page gets to detach the debugger, so
    // the service worker is told which tabs are attached and detaches them when the port drops.
    let lifeline: chrome.runtime.Port | undefined;
    let attached: number[] = [];
    const report = () => {
      if (!lifeline) {
        const port = chrome.runtime.connect({ name: LIFELINE_PORT });
        port.onDisconnect.addListener(() => {
          if (lifeline === port) lifeline = undefined;
        });
        lifeline = port;
      }
      lifeline.postMessage({ attached });
    };
    // An idle service worker is stopped after ~30s, which would drop the port and its record of
    // attached tabs. Re-reporting while tabs are attached keeps both alive.
    setInterval(() => {
      if (attached.length > 0) report();
    }, 20_000);

    const tabs = new AttachedTabs((tabIds) => {
      attached = tabIds;
      report();
    });
    window.addEventListener("pagehide", () => tabs.detachAll());

    relay.registerExtension(
      defineExtension({
        name: "browser",
        tools: browserTools(tabs),
        sections: [section("browser", () => BROWSER_PROMPT, { tag: false })],
      }),
    );
    relay.registerExtension(
      createCodemodeExtension({
        sandbox: new InlineCodemodeSandbox({
          wasm: WebAssembly.compileStreaming(fetch(quickjsUrl)),
        }),
        namespaces: BROWSER_NAMESPACES,
        models: false,
      }),
    );
    relay.registerToolView("codemode", codemodeView);

    relay.on("before_agent_start", async () => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab) return;
      return { context: `Active tab: "${tab.title ?? ""}" at ${tab.url ?? "(unknown URL)"}` };
    });

    // Stop debugging tabs once the agent is idle so the browser's debugging banner goes away.
    relay.on("run_end", () => tabs.detachAll());
  },
});
