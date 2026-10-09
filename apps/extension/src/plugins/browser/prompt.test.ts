import { CodeMode } from "@opencode/codemode";
import { Effect, Schema } from "effect";
import { expect, test } from "vite-plus/test";

import { scriptTool, type ScriptApi } from "../../core/plugin.ts";
import { scriptToolsPrompt } from "./prompt.ts";

const notes: ScriptApi = {
  name: "notes",
  description: "The user's saved notes.",
  tools: {
    add: scriptTool({
      description: "Save a note.",
      input: Schema.Struct({ text: Schema.String }),
      output: Schema.Finite,
      execute: async ({ text }) => {
        if (!text) throw new Error("A note needs text.");
        return 1;
      },
    }),
  },
};

const run = (code: string) =>
  Effect.runPromise(CodeMode.make({ tools: { notes: notes.tools } }).execute(code));

test("documents script tools with generated signatures", () => {
  const prompt = scriptToolsPrompt([notes]);
  expect(prompt).toContain("### tools.notes\n\nThe user's saved notes.");
  expect(prompt).toContain(
    "/** Save a note. */\ntools.notes.add({\n  text: string,\n}): Promise<number>",
  );
});

test("script tools validate input and report thrown errors by message", async () => {
  expect(await run(`await tools.notes.add({ text: "hi" })`)).toMatchObject({ ok: true, value: 1 });
  expect(await run(`await tools.notes.add({ text: 1 })`)).toMatchObject({
    ok: false,
    error: { kind: "InvalidToolInput" },
  });
  expect(await run(`await tools.notes.add({ text: "" })`)).toMatchObject({
    ok: false,
    error: { kind: "ToolFailure", message: "A note needs text." },
  });
});
