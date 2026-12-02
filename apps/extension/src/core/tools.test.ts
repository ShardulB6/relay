import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { InlineCodemodeSandbox } from "@earendil-works/pi-codemode/portable";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
  type Context,
  type ToolResultMessage,
} from "@earendil-works/pi-ai";
import {
  createRegistry,
  defineExtension,
  Harness,
  MemoryStorage,
} from "@earendil-works/pi-durable";
import { obj, str } from "@earendil-works/pi-schema";
import { createCodemodeExtension } from "@earendil-works/pi-durable/codemode";
import { expect, test, vi } from "vite-plus/test";

import { defineTool, type Tool } from "./plugin.ts";
import { Attachments } from "./attachments.ts";
import { Questions } from "./questions.ts";
import { chromeStore } from "./storage.ts";
import { toPiTool } from "./tools.ts";

const attachments = new Attachments(chromeStore("attachments"));

const context = BACKGROUND_CONTEXT;
const IMAGE = { type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" };

/**
 * Run `code` as the model's script, with a `value_of` tool and any `extra` ones, and return what
 * the model got back.
 */
async function runScript(code: string, questions = new Questions(), extra: Tool[] = []) {
  const values = {
    text: "hello",
    object: { a: 1 },
    image: IMAGE,
    nothing: undefined,
  } as Record<string, unknown>;
  const tools = [
    defineTool({
      name: "value_of",
      description: "Returns a value of the given kind.",
      parameters: obj({ kind: str() }),
      callers: ["scripts"],
      execute: async ({ kind }) => {
        if (kind === "fail") throw new Error("value_of broke");
        return values[kind];
      },
    }),
    ...extra,
  ];
  const registry = createRegistry();
  registry.install(
    defineExtension({
      name: "test",
      tools: tools.map((tool) => toPiTool(tool, { attachments, questions })),
    }),
  );
  const wasm = createRequire(import.meta.url).resolve("quickjs-wasi/quickjs.wasm");
  registry.install(
    createCodemodeExtension({
      sandbox: new InlineCodemodeSandbox({ wasm: WebAssembly.compile(await readFile(wasm)) }),
      models: false,
    }),
  );

  const faux = fauxProvider({ provider: "faux", models: [{ id: "m" }] });
  const models = createModels();
  models.setProvider(faux.provider);
  const requests: Context[] = [];
  faux.setResponses([
    (request) => {
      requests.push(structuredClone(request));
      return fauxAssistantMessage(fauxToolCall("codemode", { code }), { stopReason: "toolUse" });
    },
    (request) => {
      requests.push(structuredClone(request));
      return fauxAssistantMessage(fauxText("ok"));
    },
  ]);
  const harness = await Harness.open(new MemoryStorage(), { models, registry }, context);
  const conversation = await harness.root(context);
  await conversation.configure({ model: { provider: "faux", modelId: "m" } }, context);
  await conversation.submit({ type: "input", content: "go" }, context);
  await harness.waitForIdle(context);

  const result = requests[1]!.messages.findLast(
    (message): message is ToolResultMessage => message.role === "toolResult",
  )!;
  return result.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("\n");
}

/** The JSON value a script returned, which the tool result's text ends with; it starts at `open`. */
function returnedValue(text: string, open: "{" | "["): unknown {
  return JSON.parse(text.slice(text.indexOf(open)));
}

test("scripts get a plugin tool's value and can catch what it throws", async () => {
  const text = await runScript(`
const seen = {};
for (const kind of ["text", "object", "image", "nothing"]) seen[kind] = await tools.value_of({ kind });
try {
  await tools.value_of({ kind: "fail" });
} catch (error) {
  seen.error = error instanceof Error ? error.message : "not an Error";
}
return seen;`);

  expect(returnedValue(text, "{")).toEqual({
    text: "hello",
    object: { a: 1 },
    image: IMAGE,
    nothing: null,
    error: "value_of broke",
  });
});

test("a tool's callers decide whether the model, scripts, or both may call it", () => {
  const tool = (callers?: ("model" | "scripts")[]) =>
    toPiTool(
      defineTool({
        name: "t",
        description: "",
        parameters: obj({}),
        ...(callers ? { callers } : {}),
        execute: async () => "ok",
      }),
      { attachments, questions: new Questions() },
    );
  expect(tool(["scripts"]).callers).toEqual(["tools"]);
  expect(tool(["model"]).callers).toEqual(["model"]);
  expect(tool().callers).toEqual(["model", "tools"]);
});

test("a tool a script calls can ask the user, and gets the answer", async () => {
  const questions = new Questions();
  const ask = vi
    .spyOn(questions, "ask")
    .mockImplementation(async (_conversation, _call, asked) => ({
      answers: asked.map(({ question }) => ({ question, answers: ["Allow"] })),
      dismissed: false,
    }));
  const confirm = defineTool({
    name: "confirm_it",
    description: "Asks the user.",
    parameters: obj({}),
    callers: ["scripts"],
    execute: async (_args, options) =>
      options.ask({
        header: "Approve",
        question: "Allow it?",
        options: [{ label: "Allow" }, { label: "Don't allow" }],
      }),
  });

  const text = await runScript("return await tools.confirm_it({});", questions, [confirm]);
  expect(returnedValue(text, "[")).toEqual(["Allow"]);
  // Asked under the script's own nested call, which the UI shows in the conversation.
  const [, callId, asked] = ask.mock.calls[0]!;
  expect(callId).toContain("/");
  expect(asked.map(({ question }) => question)).toEqual(["Allow it?"]);

  // A dismissed question answers nothing.
  ask.mockResolvedValueOnce({ answers: [{ question: "Allow it?", answers: [] }], dismissed: true });
  const dismissed = await runScript("return await tools.confirm_it({});", questions, [confirm]);
  expect(returnedValue(dismissed, "[")).toEqual([]);
});
