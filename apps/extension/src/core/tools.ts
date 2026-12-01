import type { JsonValue } from "@earendil-works/chord/json";
import type { ImageContent } from "@earendil-works/pi-ai";
import {
  defineTool as definePiTool,
  type ToolExecutionResult,
  type ToolRegistration,
} from "@earendil-works/pi-durable";
import { unknown } from "@earendil-works/pi-schema";

import type { Attachments } from "./attachments.ts";
import type { Tool, UserQuestion } from "./plugin.ts";
import type { Questions } from "./questions.ts";

/** For tools pi runs without an abort signal. */
export const NEVER_ABORTED = new AbortController().signal;

function isImage(value: unknown): value is ImageContent {
  return (value as ImageContent | null | undefined)?.type === "image";
}

/** What the model reads of a returned value. */
function forModel(value: unknown): ToolExecutionResult["output"] {
  if (value === undefined) return [];
  if (isImage(value)) return [value];
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  return [{ type: "text", text }];
}

/**
 * Settle as `work` does, or reject as soon as `signal` aborts. pi waits for a running tool before
 * an abort completes, so Stop must not wait on a tool that ignores its signal.
 */
function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

/** What plugins' tools are given besides their arguments. */
export interface ToolServices {
  /** The files tools get from the conversation they run in. */
  attachments: Attachments;
  /** Where tools' questions for the user wait for an answer. */
  questions: Questions;
}

/**
 * A plugin's tool as pi-durable runs it. A thrown error becomes pi's error result; a returned
 * value becomes both the output the model reads and the value scripts get. pi hands each caller
 * only its own: the model never sees `structuredOutput`, and scripts never see `output`.
 */
export function toPiTool(tool: Tool, { attachments, questions }: ToolServices): ToolRegistration {
  return definePiTool({
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
    callers: (tool.callers ?? ["model", "scripts"]).map((caller) =>
      caller === "scripts" ? "tools" : "model",
    ),
    structuredOutputSchema: tool.returns ?? unknown(),
    async execute(args, api, context) {
      const signal = context.abortSignal ?? NEVER_ABORTED;
      const files = {
        names: () => attachments.names(api.conversationId),
        get: (name: string) => attachments.get(api.conversationId, name),
      };
      // Keyed by this call, like the agent's own questions, so the UI shows it in this conversation.
      const ask = async (question: UserQuestion) => {
        const { answers, dismissed } = await questions.ask(
          api.conversationId,
          api.callId,
          [question],
          signal,
        );
        return dismissed ? [] : (answers[0]?.answers ?? []);
      };
      const value = await abortable(tool.execute(args, { signal, files, ask }), signal);
      return { output: forModel(value), structuredOutput: (value ?? null) as JsonValue };
    },
  }) as ToolRegistration;
}
