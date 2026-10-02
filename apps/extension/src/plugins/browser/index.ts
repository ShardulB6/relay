import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import { Type, type ImageContent, type TextContent } from "@earendil-works/pi-ai";
import { html } from "lit";

import { definePlugin } from "../../core/plugin.ts";
import { pluginApisPrompt, SCRIPTING_PROMPT } from "./prompt.ts";
import type { ExecResult } from "./protocol.ts";
import { ScriptRuntime } from "./runtime.ts";

const MAX_LOG_CHARS = 8000;

interface ExecuteArgs {
  code?: string;
  timeoutMs?: number;
}

function formatResult(result: ExecResult, acceptsImages: boolean): (TextContent | ImageContent)[] {
  const parts: string[] = [];
  if (result.logs.length > 0) {
    const logs = result.logs.join("\n");
    parts.push(
      `Console:\n${logs.length > MAX_LOG_CHARS ? `${logs.slice(0, MAX_LOG_CHARS)}\n… [truncated]` : logs}`,
    );
  }
  parts.push(result.ok ? `Result:\n${result.value}` : `Error:\n${result.error}`);

  const content: (TextContent | ImageContent)[] = [];
  if (result.images.length > 0 && !acceptsImages) {
    parts.push(
      `(${result.images.length} image(s) omitted: the current model does not accept images. Read the page as text instead.)`,
    );
  }
  content.push({ type: "text", text: parts.join("\n\n") });
  if (acceptsImages) {
    for (const image of result.images) content.push({ type: "image", ...image });
  }
  return content;
}

function outputText(result: AgentToolResult<unknown> | undefined): string {
  return (result?.content ?? [])
    .flatMap((block) => (block.type === "text" ? [block.text] : []))
    .join("\n");
}

/**
 * Code-mode browser control: instead of one tool per action, the model writes Puppeteer scripts
 * that run in a sandboxed frame and drive tabs through chrome.debugger.
 */
export default definePlugin({
  id: "browser",
  name: "Browser scripting",
  description: "Lets the agent control tabs by writing Puppeteer scripts (the execute tool).",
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

    const runtime = new ScriptRuntime(
      () => relay.scriptApis,
      (tabIds) => {
        attached = tabIds;
        report();
      },
    );
    window.addEventListener("pagehide", () => runtime.detachAll());

    relay.registerPromptSection({ id: "browser", order: 10, content: SCRIPTING_PROMPT });
    relay.registerPromptSection({
      id: "browser-plugin-apis",
      order: 11,
      content: () => pluginApisPrompt(relay.scriptApis),
    });

    const parameters = Type.Object({
      code: Type.String({
        description:
          "JavaScript to run. Top-level await is available. A single expression returns its value; longer scripts need `return`.",
      }),
      timeoutMs: Type.Optional(
        Type.Number({ description: "Time limit in milliseconds. Default 60000." }),
      ),
    });
    const execute: AgentTool<typeof parameters> = {
      name: "execute",
      label: "Run script",
      description:
        "Run JavaScript in the browser scripting sandbox to inspect and control the user's tabs. See the Browser scripting section for the available globals.",
      parameters,
      executionMode: "sequential",
      async execute(_toolCallId, params, signal, onUpdate) {
        const result = await runtime.execute(params.code, {
          signal,
          timeoutMs: params.timeoutMs,
          onLog: (line) => onUpdate?.({ content: [{ type: "text", text: line }], details: {} }),
        });
        const acceptsImages = relay.session.model?.input.includes("image") ?? false;
        const content = formatResult(result, acceptsImages);
        if (!result.ok) {
          // Thrown errors reach the model as an error result.
          throw new Error(content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("\n"));
        }
        return { content, details: { logs: result.logs.length, images: result.images.length } };
      },
    };
    relay.registerTool(execute);

    relay.registerToolRenderer("execute", ({ args, result, isRunning }) => {
      const { code = "" } = (args ?? {}) as ExecuteArgs;
      const images = (result?.content ?? []).filter((block) => block.type === "image");
      return html`
        <details class="tool-section" ?open=${isRunning}>
          <summary>Script</summary>
          <pre><code>${code}</code></pre>
        </details>
        ${result ? html`<pre class="tool-output">${outputText(result)}</pre>` : ""}
        ${images.map(
          (image) =>
            html`<img
              class="tool-image"
              alt="Screenshot returned by the script"
              src="data:${image.mimeType};base64,${image.data}"
            />`,
        )}
      `;
    });

    relay.on("before_agent_start", async () => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab) return;
      return { context: `Active tab: "${tab.title ?? ""}" at ${tab.url ?? "(unknown URL)"}` };
    });

    // Stop debugging tabs once the agent is idle so the browser's debugging banner goes away.
    relay.on("agent_end", () => runtime.detachAll());
    relay.on("session_start", ({ reason }) => {
      if (reason === "new") runtime.reset();
    });
  },
});
