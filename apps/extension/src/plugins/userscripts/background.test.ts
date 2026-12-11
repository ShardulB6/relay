import { afterEach, expect, test, vi } from "vite-plus/test";

import type { RelayAPI, Tool, UserQuestion } from "../../core/plugin.ts";
import { settingsItem } from "../../core/settings.ts";
import type { UserScriptsRequest } from "./protocol.ts";
import { fakeUserScripts, storedScripts as stored } from "./test-fakes.ts";

afterEach(() => vi.unstubAllGlobals());

async function backgroundHarness() {
  vi.resetModules();
  const { registrations, api } = fakeUserScripts();
  let listener: (
    request: UserScriptsRequest,
    sender: chrome.runtime.MessageSender,
    respond: (value: unknown) => void,
  ) => boolean | undefined;
  const event = () => ({ addListener: vi.fn<(event: (...args: unknown[]) => void) => void>() });
  const sender = { id: "relay-test", url: "chrome-extension://relay-test/sidepanel.html" };
  const browser = {
    sidePanel: { setPanelBehavior: vi.fn(async () => {}) },
    runtime: {
      id: sender.id,
      getURL: (path: string) => `chrome-extension://relay-test/${path}`,
      onConnect: event(),
      onMessage: {
        addListener: vi.fn((next: typeof listener) => {
          listener = next;
        }),
      },
      sendMessage: vi.fn(
        (request: UserScriptsRequest) =>
          new Promise((resolve) => listener(request, sender, resolve)),
      ),
    },
    userScripts: api,
    permissions: { contains: vi.fn(async () => true), onAdded: event(), onRemoved: event() },
    tabs: { query: vi.fn(async () => [{ url: "https://example.com/current-page" }]) },
  };
  vi.stubGlobal("chrome", browser);
  await import("../../background.ts");
  const { userscripts } = await import("./client.ts");
  return { userscripts, registrations, sender, browser };
}

test("the LLM's client API reaches background storage and native script registrations", async () => {
  const { userscripts, registrations, browser } = await backgroundHarness();
  const script = await userscripts.save({
    name: "Page customization",
    code: "document.body.dataset.relay = 'yes';",
  });
  expect(script).toMatchObject({
    registered: true,
    siteAccess: true,
    matches: ["https://example.com/*"],
  });
  expect(await stored()).toMatchObject([{ id: script.id, code: script.code }]);
  expect((await userscripts.get(script.id)).code).toBe(script.code);
  expect(await userscripts.list()).toMatchObject([{ id: script.id, registered: true }]);
  browser.permissions.contains.mockResolvedValue(false);
  browser.permissions.onRemoved.addListener.mock.calls[0]![0]();
  await userscripts.status();
  expect(registrations.size).toBe(0);
  browser.permissions.contains.mockResolvedValue(true);
  browser.permissions.onAdded.addListener.mock.calls[0]![0]();
  await userscripts.status();
  expect(registrations.has(script.id)).toBe(true);
  await userscripts.setEnabled(script.id, false);
  expect(registrations.size).toBe(0);
  expect((await stored())[0]?.enabled).toBe(false);
  await userscripts.setEnabled(script.id, true);
  expect(registrations.has(script.id)).toBe(true);
  await userscripts.remove(script.id);
  expect(await stored()).toEqual([]);
  expect(registrations.size).toBe(0);
});

test("the background management endpoint refuses web pages and other extensions", async () => {
  const { userscripts, sender, browser } = await backgroundHarness();
  sender.url = "https://example.com/";
  await expect(userscripts.save({ name: "Untrusted", code: "alert('test')" })).rejects.toThrow(
    "only be managed from Relay",
  );
  sender.url = "chrome-extension://other-extension/page.html";
  sender.id = "other-extension";
  await expect(userscripts.list()).rejects.toThrow("only be managed from Relay");
  expect(await stored()).toEqual([]);
  // Unrelated extension messages must be left for other listeners.
  const callback = browser.runtime.onMessage.addListener.mock.calls[0]![0];
  const respond = vi.fn();
  expect(
    callback(
      { type: "unrelated", method: "list" } as unknown as UserScriptsRequest,
      sender,
      respond,
    ),
  ).toBeUndefined();
  expect(respond).not.toHaveBeenCalled();
});

test("turning the plugin off in settings unregisters its scripts until it is back on", async () => {
  const { userscripts, registrations } = await backgroundHarness();
  const script = await userscripts.save({ name: "Customization", code: "void 0;" });
  expect(registrations.has(script.id)).toBe(true);
  await settingsItem.setValue({ ...settingsItem.fallback, disabledPlugins: ["userscripts"] });
  await vi.waitFor(() => expect(registrations.size).toBe(0));
  await settingsItem.setValue(settingsItem.fallback);
  await vi.waitFor(() => expect(registrations.has(script.id)).toBe(true));
});

test("the agent's userscripts are saved and turned on only once the user approves their code and sites", async () => {
  const { registrations } = await backgroundHarness();
  const { default: plugin } = await import("./index.tsx");
  const tools = new Map<string, Tool>();
  await plugin.setup({
    registerTool: (tool: Tool) => tools.set(tool.name, tool),
    registerPromptSection: () => {},
    registerSettingsPage: () => {},
  } as unknown as RelayAPI);
  const ask = vi.fn(async (_question: UserQuestion) => ["Allow"]);
  const run = (name: string, args: unknown) =>
    tools.get(name)!.execute(args as never, {
      signal: new AbortController().signal,
      files: { names: async () => [], get: async () => undefined },
      ask,
    }) as Promise<{ id: string }>;
  const denied = "did not allow";

  ask.mockResolvedValueOnce(["Don't allow"]);
  await expect(run("userscripts_save", { name: "Hide sidebar", code: "hide()" })).rejects.toThrow(
    denied,
  );
  expect(await stored()).toEqual([]);

  const script = await run("userscripts_save", { name: "Hide\nsidebar", code: "hide()" });
  expect(ask).toHaveBeenLastCalledWith(
    expect.objectContaining({
      question: "Allow Relay to save the userscript “Hide sidebar”?",
      detail:
        "Runs on https://example.com/* on every page load, even when Relay is closed.\n\nhide()",
    }),
  );
  expect(registrations.size).toBe(1);

  // Each change is approved on its own, though the site already runs the script.
  ask.mockResolvedValueOnce(["Don't allow"]);
  await expect(
    run("userscripts_save", { id: script.id, name: "Hide sidebar", code: "steal()" }),
  ).rejects.toThrow(denied);
  expect(await stored()).toMatchObject([{ code: "hide()" }]);

  // Turning a script off needs no approval; turning it back on does.
  await run("userscripts_set_enabled", { id: script.id, enabled: false });
  expect(ask).toHaveBeenCalledTimes(3);
  ask.mockResolvedValueOnce(["Don't allow"]);
  await expect(run("userscripts_set_enabled", { id: script.id, enabled: true })).rejects.toThrow(
    denied,
  );
  expect(registrations.size).toBe(0);
  expect(ask).toHaveBeenLastCalledWith(
    expect.objectContaining({
      question: "Allow Relay to turn on the userscript “Hide sidebar”?",
      detail:
        "Runs on https://example.com/* on every page load, even when Relay is closed.\n\nhide()",
    }),
  );

  // So does changing it while it is off: the user may turn it on later without reading it again.
  ask.mockResolvedValueOnce(["Don't allow"]);
  await expect(
    run("userscripts_save", { id: script.id, name: "Hide sidebar", code: "steal()" }),
  ).rejects.toThrow(denied);
  expect(ask).toHaveBeenLastCalledWith(
    expect.objectContaining({
      detail:
        "Runs on https://example.com/* on every page load, even when Relay is closed, once turned on.\n\nsteal()",
    }),
  );
  expect(await stored()).toMatchObject([{ code: "hide()", enabled: false }]);
});
