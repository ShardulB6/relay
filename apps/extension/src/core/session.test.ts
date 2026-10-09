import type { AgentTool } from "@earendil-works/pi-agent-core";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
  Type,
  type Message,
} from "@earendil-works/pi-ai";
import { describe, expect, test } from "vite-plus/test";

import { PluginHost } from "./host.ts";
import { definePlugin, type RelayAPI, type RelayPlugin } from "./plugin.ts";
import { AgentSession, convertToLlm } from "./session.ts";
import { SettingsStore } from "./settings.ts";
import { memoryStore } from "./storage.ts";

/** A session wired to a scripted model, with the given plugins loaded. */
async function harness(plugins: RelayPlugin[] = []) {
  const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }] });
  const models = createModels();
  models.setProvider(faux.provider);
  const settings = new SettingsStore(memoryStore());
  await settings.update({ model: { provider: "faux", id: "faux-1" } });

  const notices: string[] = [];
  const requests: Message[][] = [];
  const sessionRef: { current?: AgentSession } = {};
  const host = new PluginHost({
    models,
    fetch,
    ui: { notify: (message) => void notices.push(message), openSettings() {}, refresh() {} },
    session: () => sessionRef.current!,
    storageFor: () => memoryStore(),
  });
  const session = new AgentSession({ host, models, settings, fetch });
  sessionRef.current = session;
  await host.load(plugins, []);

  /** Script the model's replies and record the transcript it receives for each. */
  const respond = (...replies: Parameters<typeof fauxAssistantMessage>[]) =>
    faux.setResponses(
      replies.map((reply) => (context) => {
        requests.push(structuredClone(context.messages));
        return fauxAssistantMessage(...reply);
      }),
    );
  return { session, host, models, settings, notices, requests, respond };
}

const echoTool: AgentTool = {
  name: "echo",
  label: "Echo",
  description: "Returns its input",
  parameters: Type.Object({ value: Type.String() }),
  execute: async (_id, params) => ({
    content: [{ type: "text", text: `echo:${(params as { value: string }).value}` }],
    details: undefined,
  }),
};

function withPlugin(setup: (relay: RelayAPI) => void): RelayPlugin {
  return definePlugin({ id: "test", name: "Test", setup });
}

function lastToolResult(messages: Message[]) {
  return messages.findLast((message) => message.role === "toolResult");
}

describe("convertToLlm", () => {
  test("folds context into the next user message and drops UI-only roles", () => {
    const messages = convertToLlm([
      { role: "context", text: "Active tab: example.com", timestamp: 1 },
      { role: "user", content: "hi", timestamp: 2 },
      { role: "user", content: "again", timestamp: 3 },
    ]);
    expect(messages).toEqual([
      {
        role: "user",
        content: "<context>\nActive tab: example.com\n</context>\n\nhi",
        timestamp: 2,
      },
      { role: "user", content: "again", timestamp: 3 },
    ]);
  });
});

describe("AgentSession", () => {
  test("runs tools registered by plugins and feeds results back to the model", async () => {
    const { session, respond, requests } = await harness([
      withPlugin((relay) => relay.registerTool(echoTool)),
    ]);
    respond(
      [fauxToolCall("echo", { value: "ping" }), { stopReason: "toolUse" }],
      [fauxText("done")],
    );

    await session.prompt("go");

    expect(session.error).toBeUndefined();
    expect(lastToolResult(requests[1]!)).toMatchObject({
      isError: false,
      content: [{ type: "text", text: "echo:ping" }],
    });
    expect(session.messages.at(-1)).toMatchObject({ role: "assistant", stopReason: "stop" });
  });

  test("sends plugin prompt sections and before_agent_start context to the model", async () => {
    const { session, respond, requests } = await harness([
      withPlugin((relay) => {
        relay.registerPromptSection({ id: "late", order: 200, content: "SECTION-LATE" });
        relay.registerPromptSection({ id: "early", order: 1, content: () => "SECTION-EARLY" });
        relay.on("before_agent_start", () => ({ context: "Active tab: example.com" }));
      }),
    ]);
    respond([fauxText("ok")]);

    await session.prompt("hello");

    const [system, user] = requests[0]!;
    const prompt = JSON.stringify(system);
    expect(prompt).toContain("You are Relay");
    expect(prompt.indexOf("SECTION-EARLY")).toBeLessThan(prompt.indexOf("SECTION-LATE"));
    expect(user).toMatchObject({ role: "user" });
    expect(user!.content).toContain("Active tab: example.com");
    expect(user!.content).toMatch(/\n\nhello$/);
  });

  test("tool_call hooks can block a call and tool_result hooks can rewrite a result", async () => {
    const { session, respond, requests } = await harness([
      withPlugin((relay) => {
        relay.registerTool(echoTool);
        relay.on("tool_call", ({ args }) =>
          (args as { value: string }).value === "secret"
            ? { block: true, reason: "not allowed" }
            : undefined,
        );
        relay.on("tool_result", ({ isError }) =>
          isError ? undefined : { content: [{ type: "text", text: "rewritten" }] },
        );
      }),
    ]);
    respond(
      [fauxToolCall("echo", { value: "secret" }), { stopReason: "toolUse" }],
      [fauxToolCall("echo", { value: "fine" }), { stopReason: "toolUse" }],
      [fauxText("done")],
    );

    await session.prompt("go");

    expect(lastToolResult(requests[1]!)).toMatchObject({
      isError: true,
      content: [{ type: "text", text: "not allowed" }],
    });
    expect(lastToolResult(requests[2]!)).toMatchObject({
      isError: false,
      content: [{ type: "text", text: "rewritten" }],
    });
  });

  test("input hooks can rewrite or consume what the user typed", async () => {
    const { session, respond, requests } = await harness([
      withPlugin((relay) => {
        relay.on("input", ({ text }) => (text === "swallow" ? { handled: true } : undefined));
        relay.on("input", ({ text }) => ({ text: text.toUpperCase() }));
      }),
    ]);
    respond([fauxText("ok")]);

    await session.prompt("swallow");
    expect(requests).toHaveLength(0);

    await session.prompt("shout");
    expect(requests[0]!.at(-1)!.content).toMatch(/SHOUT$/);
  });

  test("sends attached images with the user message when the model accepts them", async () => {
    const { session, respond, requests } = await harness();
    respond([fauxText("a cat")]);
    const image = { type: "image" as const, data: "iVBORw0KGgo=", mimeType: "image/png" };

    await session.prompt("what is this?", [image]);

    expect(session.error).toBeUndefined();
    const user = requests[0]!.at(-1)!;
    expect(user.role).toBe("user");
    expect(user.content).toEqual([
      { type: "text", text: expect.stringMatching(/^<context>/) },
      { type: "text", text: "what is this?" },
      image,
    ]);
    // The transcript keeps the image for display and later requests.
    expect(session.messages.find((m) => m.role === "user")).toMatchObject({
      content: [{ type: "text", text: "what is this?" }, image],
    });
  });

  test("an image-only prompt is sent and a text-only model refuses images", async () => {
    const { session, respond, requests, models } = await harness();
    respond([fauxText("ok")]);
    const image = { type: "image" as const, data: "iVBORw0KGgo=", mimeType: "image/png" };

    await session.prompt("", [image]);
    expect(requests[0]!.at(-1)!.content).toEqual([
      { type: "text", text: expect.stringMatching(/<\/context>\n\n$/) },
      image,
    ]);

    const textOnly = fauxProvider({
      provider: "faux",
      models: [{ id: "faux-1", input: ["text"] }],
    });
    models.setProvider(textOnly.provider);
    textOnly.setResponses([fauxAssistantMessage(fauxText("never"))]);
    await session.prompt("look", [image]);
    expect(session.error).toContain("does not accept images");
    expect(textOnly.state.callCount).toBe(0);
  });

  test("a failing plugin handler is reported and does not stop the run", async () => {
    const { session, respond, notices } = await harness([
      withPlugin((relay) => {
        relay.on("before_agent_start", () => {
          throw new Error("plugin bug");
        });
      }),
    ]);
    respond([fauxText("still works")]);

    await session.prompt("hello");

    expect(notices.join()).toContain("plugin bug");
    expect(session.messages.at(-1)).toMatchObject({ role: "assistant", stopReason: "stop" });
  });

  test("falls back to an available model when the selected one is unknown", async () => {
    const { session, settings } = await harness();
    await settings.update({ model: { provider: "nope", id: "nope" } });
    await session.prompt("hello");
    expect(session.model?.id).toBe("faux-1");
  });

  test("switches model when the provider's credential is not served the selected one", async () => {
    const { session, models } = await harness();
    const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }, { id: "faux-2" }] });
    models.setProvider({
      ...faux.provider,
      filterModels: (list) => list.filter((model) => model.id !== "faux-1"),
    });
    faux.setResponses([fauxAssistantMessage(fauxText("ok"))]);

    await session.prompt("hello");

    expect(session.error).toBeUndefined();
    expect(session.model?.id).toBe("faux-2");
  });

  test("restore replaces the transcript and reset starts a new session", async () => {
    const events: string[] = [];
    const { session, respond } = await harness([
      withPlugin((relay) => relay.on("session_start", ({ reason }) => void events.push(reason))),
    ]);
    respond([fauxText("one")], [fauxText("two")]);
    await session.prompt("first");
    const saved = [...session.messages];
    const firstId = session.id;

    await session.reset();
    expect(session.messages).toHaveLength(0);
    expect(session.id).not.toBe(firstId);
    expect(events).toEqual(["new"]);

    await session.restore(saved);
    expect(session.messages).toHaveLength(saved.length);
    await session.prompt("second");
    expect(session.messages.length).toBeGreaterThan(saved.length);
  });
});

describe("PluginHost", () => {
  test("skips disabled plugins and survives a plugin whose setup throws", async () => {
    const { host } = await harness();
    await host.load(
      [
        definePlugin({ id: "off", name: "Off", setup: (relay) => relay.registerTool(echoTool) }),
        definePlugin({
          id: "broken",
          name: "Broken",
          setup() {
            throw new Error("bad setup");
          },
        }),
        definePlugin({
          id: "good",
          name: "Good",
          setup: (relay) => relay.registerCommand("/hi", { description: "hi", handler() {} }),
        }),
      ],
      ["off"],
    );

    expect(host.tools).toHaveLength(0);
    expect(host.plugins.map(({ plugin, enabled, error }) => [plugin.id, enabled, error])).toEqual([
      ["off", false, undefined],
      ["broken", true, "bad setup"],
      ["good", true, undefined],
    ]);
    expect(host.commands.has("hi")).toBe(true);
  });
});
