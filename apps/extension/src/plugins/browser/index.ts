import type { AgentTool } from "@earendil-works/pi-agent-core";
import { Type, type ImageContent, type TextContent } from "@earendil-works/pi-ai";
import { CodeMode, Extension } from "@opencode/codemode";
import { Effect } from "effect";

import { definePlugin } from "../../core/plugin.ts";
import { SCRIPTING_PROMPT, scriptToolsPrompt } from "./prompt.ts";
import { AttachedTabs } from "./tabs.ts";
import { browserApis } from "./tools.ts";
import { renderExecute } from "./view.tsx";

const DEFAULT_TIMEOUT_MS = 60_000;
/** Budget for the script's result and console output together. */
const MAX_OUTPUT_BYTES = 30_000;

const timers = Extension.make({
  name: "timers",
  globals: { sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)) },
});

function describe(diagnostic: CodeMode.Diagnostic): string {
  const hints = (diagnostic.suggestions ?? []).filter((hint) => !diagnostic.message.includes(hint));
  return [`${diagnostic.kind}: ${diagnostic.message}`, ...hints].join("\n");
}

function formatResult(result: CodeMode.Result): string {
  const parts: string[] = [];
  if (result.logs?.length) parts.push(`Console:\n${result.logs.join("\n")}`);
  if (result.ok) {
    const value = result.value;
    parts.push(`Result:\n${typeof value === "string" ? value : JSON.stringify(value, null, 2)}`);
    if (result.warnings?.length) {
      parts.push(`Warnings:\n${result.warnings.map(describe).join("\n")}`);
    }
  } else {
    parts.push(`Error:\n${describe(result.error)}`);
  }
  return parts.join("\n\n");
}

/**
 * Code-mode browser control: instead of one tool per action, the model writes a script that
 * calls browser and plugin tools. @opencode/codemode interprets it, so no eval is needed.
 */
export default definePlugin({
  id: "browser",
  name: "Browser scripting",
  description: "Lets the agent control tabs by writing scripts (the execute tool).",
  setup(relay) {
    // If the side panel closes mid-run, nothing in this page gets to detach the debugger, so
    // the service worker is told which tabs are attached and detaches them when the port drops.
    let lifeline: chrome.runtime.Port | undefined;
    let attached: number[] = [];
    const report = () => {
      if (!lifeline) {
        const port = chrome.runtime.connect({ name: "relay-panel" });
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

    const scriptApis = (context: Parameters<typeof browserApis>[0]) =>
      Object.fromEntries(
        [...browserApis(context), ...relay.scriptApis].map((api) => [api.name, api.tools]),
      );

    relay.registerPromptSection({ id: "browser", order: 10, content: SCRIPTING_PROMPT });
    relay.registerPromptSection({
      id: "browser-script-tools",
      order: 11,
      content: () =>
        scriptToolsPrompt([
          ...browserApis({ tabs, activeTabId: undefined, images: [] }),
          ...relay.scriptApis,
        ]),
    });

    const parameters = Type.Object({
      code: Type.String({
        description:
          "Script to run. Top-level await is available. The final expression is the result, or use `return`.",
      }),
      timeoutMs: Type.Optional(
        Type.Number({ description: "Time limit in milliseconds. Default 60000." }),
      ),
    });
    const execute: AgentTool<typeof parameters> = {
      name: "execute",
      label: "Run script",
      description:
        "Run a script that inspects and controls the user's tabs through tools.*. See the Browser scripting section.",
      parameters,
      executionMode: "sequential",
      async execute(_toolCallId, params, signal) {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        const images: ImageContent[] = [];
        const runtime = CodeMode.make({
          tools: scriptApis({ tabs, activeTabId: tab?.id, images }),
          extensions: [timers],
          limits: {
            timeoutMs: params.timeoutMs ?? DEFAULT_TIMEOUT_MS,
            maxOutputBytes: MAX_OUTPUT_BYTES,
          },
        });
        const result = await Effect.runPromise(runtime.execute(params.code), { signal });
        const text = formatResult(result);
        // Thrown errors reach the model as an error result.
        if (!result.ok) throw new Error(text);

        const acceptsImages = relay.session.model?.input.includes("image") ?? false;
        const omitted =
          images.length > 0 && !acceptsImages
            ? `\n\n(${images.length} image(s) omitted: the current model does not accept images. Read the page as text instead.)`
            : "";
        const content: (TextContent | ImageContent)[] = [
          { type: "text", text: text + omitted },
          ...(acceptsImages ? images : []),
        ];
        return { content, details: { toolCalls: result.toolCalls.length, images: images.length } };
      },
    };
    relay.registerTool(execute);

    relay.registerToolRenderer("execute", renderExecute);

    relay.on("before_agent_start", async () => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab) return;
      return { context: `Active tab: "${tab.title ?? ""}" at ${tab.url ?? "(unknown URL)"}` };
    });

    // Stop debugging tabs once the agent is idle so the browser's debugging banner goes away.
    relay.on("agent_end", () => tabs.detachAll());
  },
});
