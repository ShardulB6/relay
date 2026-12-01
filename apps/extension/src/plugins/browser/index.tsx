import { definePlugin } from "../../core/plugin.ts";
import { KnownSites } from "./approval.ts";
import { LIFELINE_PORT } from "./background.ts";
import { BROWSER_PROMPT } from "./prompt.ts";
import { BrowserSettings } from "./settings.tsx";
import { siteOf, SitePolicies } from "./sites.ts";
import { AttachedTabs } from "./tabs.ts";
import { browserTools } from "./tools.ts";

/**
 * Browser control through scripts: instead of one model turn per action, the model writes a
 * script (pi's code mode, in the core) that calls these tools.
 */
export default definePlugin({
  id: "browser",
  name: "Browser scripting",
  description: "Lets the agent read and control your tabs from its scripts.",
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

    const sites = new SitePolicies(relay.storage);
    const known = new KnownSites();
    for (const tool of browserTools({ tabs, sites, known })) relay.registerTool(tool);
    relay.registerPromptSection(BROWSER_PROMPT);
    relay.registerSettingsPage(() => <BrowserSettings storage={relay.storage} />);

    relay.on("before_agent_start", async ({ prompt }) => {
      // Going to a site the user named, or the one they are on, is what they asked for.
      known.addFrom(prompt);
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab) return;
      let site: string | undefined;
      try {
        if (tab.url) site = siteOf(tab.url);
      } catch {
        // Not a URL with a site.
      }
      if (site && tab.url && (await sites.policy(tab.url)) === "block") {
        // Its title and URL can say who the user is.
        return { context: "Active tab: a site the user has blocked Relay on." };
      }
      if (site) known.add(site);
      return { context: `Active tab: "${tab.title ?? ""}" at ${tab.url ?? "(unknown URL)"}` };
    });

    relay.on("run_end", () => {
      // Sites named in earlier messages, or in other conversations, need approval again.
      known.clear();
      // Stop debugging tabs once the agent is idle so the browser's debugging banner goes away.
      return tabs.detachAll();
    });
  },
});
