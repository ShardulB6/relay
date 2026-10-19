import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ToolRegistration } from "@earendil-works/pi-durable";
import { afterEach, expect, test, vi } from "vite-plus/test";

import type { AttachedTabs } from "./tabs.ts";
import { browserTools } from "./tools.ts";

afterEach(() => vi.unstubAllGlobals());

const RELAY_PAGE = "chrome-extension://relay/sidepanel.html";

/** The browser tools over one tab at `url`, whose page has navigated to `pageUrl`. */
function harness(url: string, pageUrl = url) {
  const page = { url: () => pageUrl, evaluate: vi.fn(async () => "evaluated") };
  const attach = vi.fn(async () => page);
  const tabs = { page: attach } as unknown as AttachedTabs;
  vi.stubGlobal("chrome", {
    tabs: {
      get: vi.fn(async () => ({ id: 1, url })),
      create: vi.fn(async () => ({ id: 2 })),
      query: vi.fn(async () => [{ id: 1, url }]),
    },
  });
  const tools = new Map(browserTools(tabs).map((tool) => [tool.name, tool]));
  const run = (name: string, args: unknown, signal?: AbortSignal) =>
    (tools.get(name) as ToolRegistration).execute(args as never, {} as never, {
      ...BACKGROUND_CONTEXT,
      abortSignal: signal,
    });
  return { run, page, attach };
}

test("scripts cannot control Relay's own pages, which can read its credentials", async () => {
  const relayTab = harness(RELAY_PAGE);
  await expect(relayTab.run("page_evaluate", { expression: "1", tabId: 1 })).rejects.toThrow(
    "cannot be controlled",
  );
  // Refused before attaching the debugger to the page at all.
  expect(relayTab.attach).not.toHaveBeenCalled();

  // A tab that navigated there after it was attached is refused too.
  const navigated = harness("https://example.com/", RELAY_PAGE);
  await expect(navigated.run("page_evaluate", { expression: "1" })).rejects.toThrow(
    "cannot be controlled",
  );
  expect(navigated.page.evaluate).not.toHaveBeenCalled();

  const web = harness("https://example.com/");
  await expect(web.run("tabs_open", { url: RELAY_PAGE })).rejects.toThrow("cannot be controlled");
  await expect(web.run("page_goto", { url: RELAY_PAGE })).rejects.toThrow("cannot be controlled");
  expect(chrome.tabs.create).not.toHaveBeenCalled();
  await expect(web.run("page_evaluate", { expression: "1" })).resolves.toMatchObject({
    structuredOutput: "evaluated",
  });
});

test("an abort ends a tool that is still waiting", async () => {
  const { run } = harness("https://example.com/");
  const controller = new AbortController();
  const sleeping = run("sleep", { ms: 60_000 }, controller.signal);
  controller.abort(new Error("stopped"));
  await expect(sleeping).rejects.toThrow("stopped");
});
