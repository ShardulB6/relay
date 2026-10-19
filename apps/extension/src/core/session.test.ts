import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
  Type,
  type Context,
  type Message,
} from "@earendil-works/pi-ai";
import {
  createRegistry,
  defineExtension,
  defineTool,
  hook,
  section,
  Harness,
  MemoryStorage,
  ToolTask,
} from "@earendil-works/pi-durable";
import { createStore } from "jotai";
import { describe, expect, test } from "vite-plus/test";

import { PluginHost } from "./host.ts";
import { definePlugin, type RelayAPI, type RelayPlugin } from "./plugin.ts";
import { AgentSession, coreExtension, USER_ENTRY } from "./session.ts";
import { updateSettingsAtom } from "./settings.ts";

const context = BACKGROUND_CONTEXT;

/** A session on in-memory storage, wired to a scripted model, with the given plugins loaded. */
async function setup(plugins: RelayPlugin[] = []) {
  const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }] });
  const models = createModels();
  models.setProvider(faux.provider);
  const store = createStore();
  await store.set(updateSettingsAtom, { model: { provider: "faux", id: "faux-1" } });
  const registry = createRegistry();
  registry.install(coreExtension);

  const notices: string[] = [];
  const requests: Context[] = [];
  const sessionRef: { current?: AgentSession } = {};
  const host = new PluginHost({
    registry,
    models,
    fetch,
    ui: { notify: (message) => void notices.push(message), openSettings() {}, refresh() {} },
    session: () => sessionRef.current!,
  });
  await host.load(plugins, []);
  const harness = await Harness.open(new MemoryStorage(), { models, registry }, context);
  const session = new AgentSession({ harness, host, models, store });
  sessionRef.current = session;
  await session.start();

  /** Script the model's replies and record each request it receives. */
  const respond = (...replies: Parameters<typeof fauxAssistantMessage>[]) =>
    faux.setResponses(
      replies.map((reply) => (request) => {
        requests.push(structuredClone(request));
        return fauxAssistantMessage(...reply);
      }),
    );
  /** Send a message and wait until the agent is done with it. */
  const send = async (...args: Parameters<AgentSession["prompt"]>) => {
    await session.prompt(...args);
    await harness.waitForIdle(context);
  };
  return { session, host, harness, registry, models, store, notices, requests, respond, send };
}

const echoTool = defineTool({
  name: "echo",
  description: "Returns its input",
  parameters: Type.Object({ value: Type.String() }),
  execute: async ({ value }) => ({ output: [{ type: "text", text: `echo:${value}` }] }),
});

function withPlugin(setup: (relay: RelayAPI) => void): RelayPlugin {
  return definePlugin({ id: "test", name: "Test", setup });
}

function lastToolResult(messages: readonly Message[]) {
  return messages.findLast((message) => message.role === "toolResult");
}

function lastUser(messages: readonly Message[]) {
  return messages.findLast((message) => message.role === "user")!;
}

describe("AgentSession", () => {
  test("runs tools from plugin extensions and feeds results back to the model", async () => {
    const { session, respond, requests, send } = await setup([
      withPlugin((relay) =>
        relay.registerExtension(defineExtension({ name: "echo", tools: [echoTool] })),
      ),
    ]);
    respond(
      [fauxToolCall("echo", { value: "ping" }), { stopReason: "toolUse" }],
      [fauxText("done")],
    );

    await send("go");

    expect(session.error).toBeUndefined();
    expect(lastToolResult(requests[1]!.messages)).toMatchObject({
      isError: false,
      content: [{ type: "text", text: "echo:ping" }],
    });
    expect(session.view.entries.at(-1)?.model?.[0]).toMatchObject({
      role: "assistant",
      stopReason: "stop",
    });
    expect(session.isRunning).toBe(false);
  });

  test("sends extension sections and before_agent_start context, and shows only the typed text", async () => {
    const { session, respond, requests, send } = await setup([
      withPlugin((relay) => {
        relay.registerExtension(
          defineExtension({ name: "extra", sections: [section("extra", () => "SECTION-EXTRA")] }),
        );
        relay.on("before_agent_start", () => ({ context: "Active tab: example.com" }));
      }),
    ]);
    respond([fauxText("ok")]);

    await send("hello");

    const prompt = JSON.stringify(requests[0]);
    expect(prompt.indexOf("You are Relay")).toBeLessThan(prompt.indexOf("SECTION-EXTRA"));
    const user = lastUser(requests[0]!.messages);
    expect(user.content).toContain("Active tab: example.com");
    expect(user.content).toMatch(/\n\nhello$/);
    expect(session.view.entries.find((entry) => entry.kind === USER_ENTRY)?.data).toEqual({
      text: "hello",
    });
  });

  test("extension hooks can block a tool call", async () => {
    const { respond, requests, send } = await setup([
      withPlugin((relay) =>
        relay.registerExtension(
          defineExtension({
            name: "guard",
            tools: [echoTool],
            hooks: [
              hook(ToolTask, {
                beforeTool: (call) =>
                  call.arguments.value === "secret" ? { block: "not allowed" } : undefined,
              }),
            ],
          }),
        ),
      ),
    ]);
    respond(
      [fauxToolCall("echo", { value: "secret" }), { stopReason: "toolUse" }],
      [fauxText("done")],
    );

    await send("go");

    const result = lastToolResult(requests[1]!.messages);
    expect(result).toMatchObject({ isError: true });
    expect(JSON.stringify(result!.content)).toContain("not allowed");
  });

  test("input hooks can rewrite or consume what the user typed", async () => {
    const { respond, requests, send } = await setup([
      withPlugin((relay) => {
        relay.on("input", ({ text }) => (text === "swallow" ? { handled: true } : undefined));
        relay.on("input", ({ text }) => ({ text: text.toUpperCase() }));
      }),
    ]);
    respond([fauxText("ok")]);

    await send("swallow");
    expect(requests).toHaveLength(0);

    await send("shout");
    expect(lastUser(requests[0]!.messages).content).toMatch(/SHOUT$/);
  });

  test("sends attached images when the model accepts them, and refuses them otherwise", async () => {
    const { session, respond, requests, send, models } = await setup();
    respond([fauxText("a cat")]);
    const image = { type: "image" as const, data: "iVBORw0KGgo=", mimeType: "image/png" };

    await send("what is this?", [image]);

    expect(session.error).toBeUndefined();
    expect(lastUser(requests[0]!.messages).content).toEqual([
      { type: "text", text: expect.stringMatching(/^<context>[\s\S]*\n\nwhat is this\?$/) },
      image,
    ]);

    const textOnly = fauxProvider({
      provider: "faux",
      models: [{ id: "faux-1", input: ["text"] }],
    });
    models.setProvider(textOnly.provider);
    textOnly.setResponses([fauxAssistantMessage(fauxText("never"))]);
    await send("look", [image]);
    expect(session.error).toContain("does not accept images");
    expect(textOnly.state.callCount).toBe(0);
  });

  test("a failing plugin handler is reported and does not stop the run", async () => {
    const { session, respond, notices, send } = await setup([
      withPlugin((relay) => {
        relay.on("before_agent_start", () => {
          throw new Error("plugin bug");
        });
      }),
    ]);
    respond([fauxText("still works")]);

    await send("hello");

    expect(notices.join()).toContain("plugin bug");
    expect(session.view.entries.at(-1)?.model?.[0]).toMatchObject({ stopReason: "stop" });
  });

  test("forwards agent events to plugins", async () => {
    const events: string[] = [];
    const { respond, send } = await setup([
      withPlugin((relay) => {
        relay.on("run_start", () => void events.push("run_start"));
        relay.on("run_end", () => void events.push("run_end"));
      }),
    ]);
    respond([fauxText("ok")]);

    await send("hello");
    // Events are delivered after their commit; give the stream a moment to drain.
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(events).toEqual(["run_start", "run_end"]);
  });

  test("falls back to an available model when the selected one is unknown", async () => {
    const { session, store, respond, send } = await setup();
    respond([fauxText("ok")]);
    await store.set(updateSettingsAtom, { model: { provider: "nope", id: "nope" } });
    await send("hello");
    expect(session.model?.id).toBe("faux-1");
  });

  test("switches model when the provider's credential is not served the selected one", async () => {
    const { session, models, send } = await setup();
    const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }, { id: "faux-2" }] });
    models.setProvider({
      ...faux.provider,
      filterModels: (list) => list.filter((model) => model.id !== "faux-1"),
    });
    faux.setResponses([fauxAssistantMessage(fauxText("ok"))]);

    await send("hello");

    expect(session.error).toBeUndefined();
    expect(session.model?.id).toBe("faux-2");
    expect(faux.state.callCount).toBe(1);
  });

  test("reset opens a new conversation, which the next start reopens", async () => {
    const events: string[] = [];
    const plugin = withPlugin((relay) =>
      relay.on("conversation_start", ({ reason }) => void events.push(reason)),
    );
    const { session, harness, host, models, store, respond, send } = await setup([plugin]);
    respond([fauxText("one")]);
    await send("first");
    const first = session.conversationId;

    await session.reset();
    expect(session.conversationId).not.toBe(first);
    expect(session.view.entries).toHaveLength(0);
    expect(events).toEqual(["startup", "new"]);

    const reopened = new AgentSession({ harness, host, models, store });
    await reopened.start();
    expect(reopened.conversationId).toBe(session.conversationId);
  });

  test("drops a message whose conversation was replaced while it was being prepared", async () => {
    let release!: () => void;
    const preparing = new Promise<void>((resolve) => (release = resolve));
    const plugin = withPlugin((relay) =>
      relay.on("before_agent_start", async () => {
        await preparing;
        return { context: "slow context" };
      }),
    );
    const { session, harness, respond, requests } = await setup([plugin]);
    respond([fauxText("never sent")]);
    const first = session.conversationId;

    const sending = session.prompt("for the first conversation");
    await session.reset();
    release();
    await sending;
    await harness.waitForIdle(context);

    expect(session.conversationId).not.toBe(first);
    expect(session.view.entries).toHaveLength(0);
    expect(requests).toHaveLength(0);
  });
});

describe("PluginHost", () => {
  test("skips disabled plugins and survives a plugin whose setup throws", async () => {
    const { host, registry } = await setup();
    await host.load(
      [
        definePlugin({
          id: "off",
          name: "Off",
          setup: (relay) =>
            relay.registerExtension(defineExtension({ name: "off", tools: [echoTool] })),
        }),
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

    expect(registry.snapshot().tools()).toHaveLength(0);
    expect(host.plugins.map(({ plugin, enabled, error }) => [plugin.id, enabled, error])).toEqual([
      ["off", false, undefined],
      ["broken", true, "bad setup"],
      ["good", true, undefined],
    ]);
    expect(host.commands.has("hi")).toBe(true);
  });
});
