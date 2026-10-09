import type { ImageContent } from "@earendil-works/pi-ai";
import { Schema } from "effect";
import type {
  ElementHandle,
  KeyInput,
  Page,
} from "puppeteer-core/lib/puppeteer/puppeteer-core-browser.js";

import { scriptTool, type ScriptApi } from "../../core/plugin.ts";
import { resolveRefInPage, snapshotInPage } from "./snapshot.ts";
import { tabInfo, type AttachedTabs } from "./tabs.ts";

export interface ScriptContext {
  tabs: AttachedTabs;
  /** The tab the user was looking at when the script started. */
  activeTabId: number | undefined;
  /** Screenshots taken by the script, returned to the model as images. */
  images: ImageContent[];
}

const TabId = Schema.optionalKey(
  Schema.Int.annotate({ description: "Tab from tools.tabs.*. Default: the active tab." }),
);
const Target = {
  ref: Schema.optionalKey(
    Schema.String.annotate({ description: 'Ref from the latest snapshot, e.g. "e12".' }),
  ),
  selector: Schema.optionalKey(
    Schema.String.annotate({ description: "CSS selector; waits up to 10s for a match." }),
  ),
  tabId: TabId,
};
const Navigation = Schema.optionalKey(
  Schema.Boolean.annotate({ description: "Wait for the navigation this action triggers." }),
);
const Tab = Schema.Struct({
  id: Schema.Int,
  title: Schema.String,
  url: Schema.String,
  active: Schema.Boolean,
  windowId: Schema.Int,
});

async function page(context: ScriptContext, tabId = context.activeTabId): Promise<Page> {
  if (tabId === undefined) {
    throw new Error("There is no active tab. Open one with tools.tabs.open({ url }).");
  }
  try {
    return await context.tabs.page(tabId);
  } catch (error) {
    throw new Error(
      `Tab ${tabId} cannot be controlled (${error instanceof Error ? error.message : String(error)}). Browser-internal pages such as chrome:// are protected; open a regular page with tools.tabs.open({ url }).`,
    );
  }
}

async function element(
  target: Page,
  { ref, selector }: { ref?: string; selector?: string },
): Promise<ElementHandle<Element>> {
  if (ref) {
    const handle = await target.evaluateHandle(resolveRefInPage, ref);
    const found = handle.asElement() as ElementHandle<Element> | null;
    if (found) return found;
    await handle.dispose();
    throw new Error(
      `Unknown or stale ref "${ref}". Refs only live until the next snapshot or navigation; take a new snapshot.`,
    );
  }
  if (selector) {
    const found = await target.waitForSelector(selector, { timeout: 10_000 });
    if (found) return found;
  }
  throw new Error(selector ? `No element matches ${selector}.` : "Pass a ref or a selector.");
}

/** Run `action` on the targeted element, optionally waiting for the navigation it causes. */
async function act<T>(
  context: ScriptContext,
  input: { ref?: string; selector?: string; tabId?: number; navigation?: boolean },
  action: (handle: ElementHandle<Element>, target: Page) => Promise<T>,
): Promise<T> {
  const target = await page(context, input.tabId);
  const handle = await element(target, input);
  try {
    if (!input.navigation) return await action(handle, target);
    const [, result] = await Promise.all([target.waitForNavigation(), action(handle, target)]);
    return result;
  } finally {
    await handle.dispose();
  }
}

export function browserApis(context: ScriptContext): ScriptApi[] {
  const tabs: ScriptApi = {
    name: "tabs",
    description: "The user's browser tabs.",
    tools: {
      list: scriptTool({
        description: "All open tabs.",
        input: Schema.Struct({}),
        output: Schema.Array(Tab),
        execute: async () => (await chrome.tabs.query({})).map(tabInfo),
      }),
      current: scriptTool({
        description: "The tab the user is looking at.",
        input: Schema.Struct({}),
        output: Schema.NullOr(Tab),
        execute: async () => {
          const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
          return tab ? tabInfo(tab) : null;
        },
      }),
      open: scriptTool({
        description: "Open a new tab and wait for it to load. Pass its id as tabId to page tools.",
        input: Schema.Struct({ url: Schema.String, active: Schema.optionalKey(Schema.Boolean) }),
        output: Tab,
        execute: async ({ url, active = true }) => {
          const tab = await chrome.tabs.create({ url: "about:blank", active });
          if (tab.id === undefined) throw new Error("Chrome did not return the new tab");
          await (await page(context, tab.id)).goto(url);
          return tabInfo(await chrome.tabs.get(tab.id));
        },
      }),
      activate: scriptTool({
        description: "Bring a tab to the front.",
        input: Schema.Struct({ tabId: Schema.Int }),
        execute: async ({ tabId }) => {
          const tab = await chrome.tabs.update(tabId, { active: true });
          if (tab) await chrome.windows.update(tab.windowId, { focused: true });
        },
      }),
      close: scriptTool({
        description: "Close a tab.",
        input: Schema.Struct({ tabId: Schema.Int }),
        execute: ({ tabId }) => chrome.tabs.remove(tabId),
      }),
    },
  };

  const pageApi: ScriptApi = {
    name: "page",
    description:
      "Read and drive a tab. Every tool takes an optional tabId and defaults to the active tab. Elements are targeted by a ref from snapshot() or a CSS selector.",
    tools: {
      snapshot: scriptTool({
        description:
          "A compact text view of the page: headings, text, and interactive elements labelled with refs such as [e12]. Refs go stale after a navigation or a new snapshot.",
        input: Schema.Struct({
          within: Schema.optionalKey(
            Schema.String.annotate({ description: "CSS selector that scopes the snapshot." }),
          ),
          interactiveOnly: Schema.optionalKey(Schema.Boolean),
          maxChars: Schema.optionalKey(Schema.Int.annotate({ description: "Default 12000." })),
          tabId: TabId,
        }),
        output: Schema.String,
        execute: async ({ tabId, ...options }) =>
          (await page(context, tabId)).evaluate(snapshotInPage, options),
      }),
      goto: scriptTool({
        description: "Navigate and wait for the page to load.",
        input: Schema.Struct({ url: Schema.String, tabId: TabId }),
        output: Schema.Struct({ url: Schema.String, title: Schema.String }),
        execute: async ({ url, tabId }) => {
          const target = await page(context, tabId);
          await target.goto(url);
          return { url: target.url(), title: await target.title() };
        },
      }),
      click: scriptTool({
        description: "Click an element.",
        input: Schema.Struct({ ...Target, navigation: Navigation }),
        execute: (input) => act(context, input, (handle) => handle.click()),
      }),
      fill: scriptTool({
        description: "Replace the value of a text field, select, or contenteditable element.",
        input: Schema.Struct({ ...Target, text: Schema.String }),
        execute: (input) => act(context, input, (handle) => handle.asLocator().fill(input.text)),
      }),
      type: scriptTool({
        description: "Type text into an element, after its current value.",
        input: Schema.Struct({ ...Target, text: Schema.String }),
        execute: (input) => act(context, input, (handle) => handle.type(input.text)),
      }),
      press: scriptTool({
        description:
          'Press a key such as "Enter", "Tab" or "ArrowDown" on an element, or on the focused element when no target is given.',
        input: Schema.Struct({ ...Target, key: Schema.String, navigation: Navigation }),
        execute: async (input) => {
          const key = input.key as KeyInput;
          if (input.ref || input.selector) {
            return act(context, input, (handle) => handle.press(key));
          }
          const target = await page(context, input.tabId);
          if (!input.navigation) return target.keyboard.press(key);
          await Promise.all([target.waitForNavigation(), target.keyboard.press(key)]);
        },
      }),
      select: scriptTool({
        description: "Choose options of a <select> by value. Returns the selected values.",
        input: Schema.Struct({ ...Target, values: Schema.Array(Schema.String) }),
        output: Schema.Array(Schema.String),
        execute: (input) => act(context, input, (handle) => handle.select(...input.values)),
      }),
      hover: scriptTool({
        description: "Move the mouse over an element.",
        input: Schema.Struct(Target),
        execute: (input) => act(context, input, (handle) => handle.hover()),
      }),
      evaluate: scriptTool({
        description:
          "Evaluate a JavaScript expression in the page and return its JSON value. Promises are awaited. Use an IIFE for statements: (() => { ... })().",
        input: Schema.Struct({ expression: Schema.String, tabId: TabId }),
        output: Schema.Json,
        execute: async ({ expression, tabId }) =>
          (await (await page(context, tabId)).evaluate(expression)) as Schema.Json,
      }),
      waitFor: scriptTool({
        description:
          "Wait until a selector matches a visible element, or for the next navigation. Default timeout 30000ms.",
        input: Schema.Struct({
          selector: Schema.optionalKey(Schema.String),
          navigation: Schema.optionalKey(Schema.Boolean),
          timeoutMs: Schema.optionalKey(Schema.Int),
          tabId: TabId,
        }),
        execute: async ({ selector, navigation, timeoutMs, tabId }) => {
          const target = await page(context, tabId);
          if (selector) {
            await (
              await target.waitForSelector(selector, { visible: true, timeout: timeoutMs })
            )?.dispose();
          } else if (navigation) {
            await target.waitForNavigation({ timeout: timeoutMs });
          } else {
            throw new Error("Pass a selector or navigation: true.");
          }
        },
      }),
      screenshot: scriptTool({
        description:
          "Capture the viewport, the full page, or one element. You receive the image with the result. Prefer snapshot() or evaluate() for reading text.",
        input: Schema.Struct({ ...Target, fullPage: Schema.optionalKey(Schema.Boolean) }),
        output: Schema.String,
        execute: async ({ ref, selector, tabId, fullPage }) => {
          const target = await page(context, tabId);
          const options = { type: "jpeg", quality: 70, encoding: "base64" } as const;
          let data: string;
          if (ref || selector) {
            const handle = await element(target, { ref, selector });
            try {
              data = await handle.screenshot(options);
            } finally {
              await handle.dispose();
            }
          } else {
            data = await target.screenshot({ ...options, fullPage });
          }
          context.images.push({ type: "image", data, mimeType: "image/jpeg" });
          return `[image ${context.images.length}]`;
        },
      }),
    },
  };

  return [tabs, pageApi];
}
