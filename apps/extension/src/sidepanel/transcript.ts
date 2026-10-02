import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, ToolCall, ToolResultMessage } from "@earendil-works/pi-ai";
import { html, nothing, type TemplateResult } from "lit";

import type { RelayApp } from "../core/app.ts";
import { markdown } from "./markdown.ts";

function text(content: ToolResultMessage["content"]): string {
  return content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("\n");
}

function renderToolCall(
  app: RelayApp,
  call: ToolCall,
  result: ToolResultMessage | undefined,
): TemplateResult {
  const { session, host } = app;
  const isRunning = !result && (session.pendingToolCalls.has(call.id) || session.isRunning);
  const isError = result?.isError ?? false;
  const tool = host.tools.find((candidate) => candidate.name === call.name);
  const renderer = host.toolRenderers.get(call.name);
  const status = isRunning ? "running" : isError ? "error" : result ? "done" : "stopped";

  let body: unknown;
  if (renderer) {
    try {
      body = renderer({
        args: call.arguments,
        result: result && { content: result.content, details: result.details },
        isError,
        isRunning,
      });
    } catch (error) {
      body = html`<pre class="tool-output">Renderer failed: ${String(error)}</pre>`;
    }
  } else {
    body = html`
      <pre><code>${JSON.stringify(call.arguments ?? {}, null, 2)}</code></pre>
      ${result ? html`<pre class="tool-output">${text(result.content)}</pre>` : nothing}
    `;
  }

  return html`
    <div class="tool ${status}">
      <div class="tool-head">
        <span class="tool-name">${tool?.label ?? call.name}</span>
        <span class="tool-status">${status}</span>
      </div>
      <div class="tool-body">${body}</div>
    </div>
  `;
}

function renderAssistant(
  app: RelayApp,
  message: AssistantMessage,
  results: Map<string, ToolResultMessage>,
  streaming: boolean,
): TemplateResult {
  return html`
    <div class="message assistant ${streaming ? "streaming" : ""}">
      ${message.content.map((block) => {
        if (block.type === "text") {
          return block.text.trim()
            ? html`<div class="prose">${markdown(block.text, !streaming)}</div>`
            : nothing;
        }
        if (block.type === "thinking") {
          return block.thinking.trim()
            ? html`<details class="thinking">
                <summary>Thinking</summary>
                <div class="prose">${markdown(block.thinking, !streaming)}</div>
              </details>`
            : nothing;
        }
        return renderToolCall(app, block, results.get(block.id));
      })}
      ${
        message.stopReason === "error"
          ? html`<div class="error" role="alert">
              ${message.errorMessage ?? "The request failed."}
            </div>`
          : nothing
      }
      ${message.stopReason === "aborted" ? html`<div class="muted">Stopped.</div>` : nothing}
    </div>
  `;
}

function renderUser(message: Extract<AgentMessage, { role: "user" }>): TemplateResult {
  const content =
    typeof message.content === "string"
      ? message.content
      : message.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("\n");
  return html`<div class="message user">${content}</div>`;
}

/** The conversation, with each tool result shown inside the call that produced it. */
export function renderTranscript(app: RelayApp): TemplateResult {
  const { session } = app;
  const results = new Map<string, ToolResultMessage>();
  for (const message of session.messages) {
    if (message.role === "toolResult") results.set(message.toolCallId, message);
  }

  const streaming = session.streamingMessage;
  return html`
    ${session.messages.map((message) => {
      if (message.role === "user") return renderUser(message);
      if (message.role === "assistant") return renderAssistant(app, message, results, false);
      // Tool results render inside their call; context and system messages are for the model.
      return nothing;
    })}
    ${streaming?.role === "assistant" ? renderAssistant(app, streaming, results, true) : nothing}
    ${session.isRunning && !streaming ? html`<div class="muted working">Working…</div>` : nothing}
    ${session.error ? html`<div class="error" role="alert">${session.error}</div>` : nothing}
  `;
}
