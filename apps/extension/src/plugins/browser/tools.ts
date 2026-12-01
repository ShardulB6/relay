import type { ImageContent } from "@earendil-works/pi-ai";
import {
  arr,
  bool,
  int,
  lit,
  nullable,
  obj,
  opt,
  str,
  unknown,
  type Schema,
} from "@earendil-works/pi-schema";
import type {
  ElementHandle,
  ElementScreenshotOptions,
  Keyboard,
  KeyInput,
  Page,
} from "puppeteer-core/lib/puppeteer/puppeteer-core-browser.js";

import { errorMessage } from "../../core/errors.ts";
import { defineTool, type Tool, type ToolOptions } from "../../core/plugin.ts";
import {
  approve,
  approveNavigation,
  assertNotBlocked,
  describeInPage,
  secretError,
  type ElementInfo,
  type KnownSites,
} from "./approval.ts";
import { siteOf, type SitePolicies } from "./sites.ts";
import { resolveRefInPage, snapshotInPage } from "./snapshot.ts";
import { tabInfo, TabSchema, type AttachedTabs } from "./tabs.ts";

/** What the browser tools work with. */
export interface Browser {
  tabs: AttachedTabs;
  /** The user's policy for each site. */
  sites: SitePolicies;
  /** Sites the user named, which scripts may go to without asking. */
  known: KnownSites;
}

/** A browser tool: only scripts call it, so one script can chain many browser actions. */
function scriptTool<P extends Schema>(tool: Omit<Tool<P>, "callers">): Tool<P> {
  return defineTool({ ...tool, callers: ["scripts"] });
}

/**
 * Scripts may only control web pages. Relay's own pages (chrome-extension://) can read its stored
 * credentials, so a script that reached one could too. So can an about:blank page one of them
 * opened, which shares its origin.
 */
function assertControllable(url: string): void {
  let protocol: string;
  try {
    protocol = new URL(url).protocol;
  } catch {
    throw new Error(`Not a valid URL: ${url}`);
  }
  if (protocol === "http:" || protocol === "https:") return;
  throw new Error(
    `${url} cannot be controlled: scripts can only control http(s) pages. Open one with tools.tabs_open({ url }).`,
  );
}

const TabId = opt(int({ description: "Tab from tools.tabs_*. Default: the active tab." }));
const Target = {
  ref: opt(str({ description: 'Ref from the latest snapshot, e.g. "e12".' })),
  selector: opt(str({ description: "CSS selector; waits up to 10s for a match." })),
  tabId: TabId,
};
const Navigation = opt(bool({ description: "Wait for the navigation this action triggers." }));
/** An image block, which scripts show to the model with `image(block)`. */
const Image = obj({
  type: lit("image"),
  data: str(),
  mimeType: str(),
});

async function activeTabId(): Promise<number> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id === undefined) {
    throw new Error("There is no active tab. Open one with tools.tabs_open({ url }).");
  }
  return tab.id;
}

async function attach(tabs: AttachedTabs, tabId: number, signal: AbortSignal): Promise<Page> {
  try {
    return await tabs.page(tabId, signal);
  } catch (error) {
    if (signal.aborted) throw error;
    const message = errorMessage(error);
    if (/different extension/i.test(message)) {
      throw new Error(
        `Tab ${tabId} cannot be controlled: another extension (often a password manager or autofill tool) has its own popup open inside the page, which Chrome does not allow Relay to control. Do not retry: ask the user to close that popup or turn the extension off for this site.`,
      );
    }
    throw new Error(
      `Tab ${tabId} cannot be controlled (${message}). Open a regular page with tools.tabs_open({ url }).`,
    );
  }
}

/**
 * Run `action` on the tab's page. Its signal also aborts when Chrome detaches from the tab, and
 * an action that fails after that reports why the tab was lost.
 */
async function withPage<T>(
  { tabs, sites }: Browser,
  signal: AbortSignal,
  tabId: number | undefined,
  action: (target: Page, signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const id = tabId ?? (await activeTabId());
  // Checked before attaching, and again after: the tab may have navigated since it was attached.
  const tab = await chrome.tabs.get(id);
  for (const url of [tab.url, tab.pendingUrl]) {
    if (!url) continue;
    assertControllable(url);
    await assertNotBlocked(sites, url);
  }
  const target = await attach(tabs, id, signal);
  assertControllable(target.url());
  await assertNotBlocked(sites, target.url());
  const lost = tabs.lost(id);
  try {
    return await action(target, AbortSignal.any([signal, lost]));
  } catch (error) {
    if (lost.aborted && !signal.aborted) throw lost.reason;
    throw error;
  }
}

async function element(
  target: Page,
  { ref, selector }: { ref?: string; selector?: string },
  signal: AbortSignal,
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
    const found = await target.waitForSelector(selector, { timeout: 10_000, signal });
    if (found) return found;
  }
  throw new Error(selector ? `No element matches ${selector}.` : "Pass a ref or a selector.");
}

/**
 * Typing a line break into a single-line field presses Enter, which submits its form. The field
 * could not hold the line break anyway.
 */
async function assertFits(handle: ElementHandle<Element>, text: string): Promise<void> {
  if (!/[\r\n]/.test(text)) return;
  if (await handle.evaluate((el) => el instanceof HTMLInputElement)) {
    throw new Error(
      "This is a single-line field: typing a line break into it presses Enter, which can submit the form. Join the lines with a separator instead, and use page_press to press Enter on purpose.",
    );
  }
}

const MODIFIERS = new Set(["Alt", "Control", "Meta", "Shift"]);
/**
 * Editing shortcuts Chrome on macOS only runs when CDP names their command, by modifiers (in
 * Alt, Control, Meta, Shift order) and key.
 */
const MAC_COMMANDS: Record<string, string> = {
  "Meta+a": "selectAll",
  "Meta+c": "copy",
  "Meta+x": "cut",
  "Meta+v": "paste",
  "Meta+z": "undo",
  "Meta+Shift+z": "redo",
  "Meta+Backspace": "deleteToBeginningOfLine",
  "Meta+Delete": "deleteToEndOfLine",
  "Alt+Backspace": "deleteWordBackward",
  "Alt+Delete": "deleteWordForward",
  "Meta+ArrowLeft": "moveToBeginningOfLine",
  "Meta+ArrowRight": "moveToEndOfLine",
  "Meta+ArrowUp": "moveToBeginningOfDocument",
  "Meta+ArrowDown": "moveToEndOfDocument",
  "Alt+ArrowLeft": "moveWordLeft",
  "Alt+ArrowRight": "moveWordRight",
  "Meta+Shift+ArrowLeft": "moveToBeginningOfLineAndModifySelection",
  "Meta+Shift+ArrowRight": "moveToEndOfLineAndModifySelection",
  "Meta+Shift+ArrowUp": "moveToBeginningOfDocumentAndModifySelection",
  "Meta+Shift+ArrowDown": "moveToEndOfDocumentAndModifySelection",
  "Alt+Shift+ArrowLeft": "moveWordLeftAndModifySelection",
  "Alt+Shift+ArrowRight": "moveWordRightAndModifySelection",
};

/** Press a key or a combination such as "Control+A", "ControlOrMeta+A" or "Shift+Tab". */
async function pressKeys(keyboard: Keyboard, combo: string): Promise<void> {
  const parts = combo.split("+");
  // A "+" key splits into two empty parts: "Control++" is Control and "+".
  if (combo.endsWith("+")) parts.splice(-2, 2, "+");
  const key = parts.pop() as KeyInput;
  const mac = navigator.platform.startsWith("Mac");
  const modifiers = parts.map((part) => {
    const modifier = part === "ControlOrMeta" ? (mac ? "Meta" : "Control") : part;
    if (!MODIFIERS.has(modifier)) throw new Error(`Unknown modifier "${part}" in "${combo}".`);
    return modifier as KeyInput;
  });
  const command = mac
    ? MAC_COMMANDS[[...modifiers.toSorted(), key.length === 1 ? key.toLowerCase() : key].join("+")]
    : undefined;
  for (const modifier of modifiers) await keyboard.down(modifier);
  try {
    await keyboard.press(key, command ? { commands: [command] } : {});
  } finally {
    for (const modifier of modifiers.toReversed()) await keyboard.up(modifier);
  }
}

/** A file on its way into the page, its bytes in base64. */
interface UploadedFile {
  name: string;
  type: string;
  data: string;
}

/**
 * Put `file` into the file upload field at `target`, as if the user had picked it. The field is
 * often hidden behind a button, so `target` may also be its label, or an element beside it: the
 * one upload field within a few levels of `target`, never one further away, in another form.
 * Returns an error message when there is no such field, or several.
 *
 * Runs inside the page (serialized by `evaluate`), so it must stay self-contained.
 */
export function uploadInPage(target: Element, file: UploadedFile): string | undefined {
  const isFileInput = (el: unknown): el is HTMLInputElement =>
    el instanceof HTMLInputElement && el.type === "file";
  let input = isFileInput(target)
    ? target
    : target instanceof HTMLLabelElement && isFileInput(target.control)
      ? target.control
      : undefined;
  const LEVELS = 3;
  let scope: Element | null = target;
  for (let level = 0; !input && scope && level <= LEVELS; level++) {
    const found = scope.querySelectorAll('input[type="file"]');
    if (found.length > 1) {
      return 'Several file upload fields are there. Target the right <input type="file"> with a selector.';
    }
    if (found.length === 1) input = found[0] as HTMLInputElement;
    // Not past the form, whose other upload fields are not this one's.
    if (scope instanceof HTMLFormElement || scope === document.body) break;
    scope = scope.parentElement;
  }
  if (!input) {
    return 'No file upload field there. Target the <input type="file"> itself; it is often hidden, so find it with page_evaluate and pass a selector.';
  }
  const transfer = new DataTransfer();
  transfer.items.add(new File([Uint8Array.fromBase64(file.data)], file.name, { type: file.type }));
  input.files = transfer.files;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
  return undefined;
}

/**
 * Chrome stops rendering a tab the user is not looking at. Puppeteer's own scrolling and
 * actionability checks wait for a rendered frame (an IntersectionObserver callback, or
 * requestAnimationFrame), so in a background tab they never finish. The helpers below scroll and
 * point at elements without waiting for one.
 */
async function scrollIntoView(handle: ElementHandle<Element>): Promise<void> {
  // "nearest" scrolls every scrolling box and frame the element is hidden in, and nothing when it
  // is already in view.
  await handle.evaluate((el) =>
    el.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" }),
  );
}

/** Where to aim the mouse at the element, scrolled into view first. */
async function pointAt(handle: ElementHandle<Element>): Promise<{ x: number; y: number }> {
  await scrollIntoView(handle);
  return handle.clickablePoint();
}

const SCREENSHOT_TIMEOUT_MS = 10_000;

/** `work`, or an error with `message` once `ms` have passed without it settling. */
function within<T>(work: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([work, expired]).finally(() => clearTimeout(timer));
}

/**
 * Run `action` on the targeted element, optionally waiting for the navigation it causes. `check`
 * runs first, without that wait, for approvals: the navigation must not time out while the user
 * decides.
 */
function act<T>(
  browser: Browser,
  input: { ref?: string; selector?: string; tabId?: number; navigation?: boolean },
  signal: AbortSignal,
  action: (handle: ElementHandle<Element>, signal: AbortSignal) => Promise<T>,
  check?: (handle: ElementHandle<Element>, target: Page) => Promise<void>,
): Promise<T> {
  return withPage(browser, signal, input.tabId, async (target, signal) => {
    const handle = await element(target, input, signal);
    try {
      await check?.(handle, target);
      if (!input.navigation) return await action(handle, signal);
      const [, result] = await Promise.all([
        target.waitForNavigation({ signal }),
        action(handle, signal),
      ]);
      return result;
    } finally {
      await handle.dispose();
    }
  });
}

/** What the targeted element is, as far as approvals go. */
function describe(handle: ElementHandle<Element>): Promise<ElementInfo> {
  return handle.evaluate(describeInPage);
}

/**
 * Have the user approve `action` on the element, unless the site's policy decides. The page may
 * change while they decide, so the element must still be there, on the same page, afterwards.
 */
async function approveOn(
  { sites }: Browser,
  ask: ToolOptions["ask"],
  target: Page,
  handle: ElementHandle<Element>,
  header: string,
  action: string,
): Promise<void> {
  const url = target.url();
  const asked = await approve(sites, ask, { url, header, action: `${action} on ${siteOf(url)}` });
  if (asked && (target.url() !== url || !(await handle.evaluate((el) => el.isConnected)))) {
    throw new Error(
      "The page changed while the user was deciding, so nothing was done. Take a new snapshot and try again.",
    );
  }
}

/** Typing into a field: never a secret, and approved when its line breaks may send it. */
async function approveTyping(
  browser: Browser,
  ask: ToolOptions["ask"],
  target: Page,
  handle: ElementHandle<Element>,
  text: string,
): Promise<void> {
  const info = await describe(handle);
  if (info.secret) throw secretError(info.secret);
  // Enter in a chat box sends the message, and a line break is typed as Enter.
  if (/[\r\n]/.test(text) && info.multiline && !info.search) {
    await approveOn(
      browser,
      ask,
      target,
      handle,
      "Send",
      `type text with line breaks into “${info.label}”, where Enter may send it,`,
    );
  }
}

/** Whether `combo` presses Enter (not Shift+Enter, which adds a line), or Space. */
function pressesKey(combo: string, key: "Enter" | "Space"): boolean {
  const parts = combo.split("+");
  const last = parts.at(-1);
  if (key === "Space") return combo === " " || last === "Space";
  return (last === "Enter" || last === "NumpadEnter") && !parts.includes("Shift");
}

/** The tools scripts use to inspect and control the user's tabs. */
export function browserTools(browser: Browser): Tool[] {
  const { tabs, sites, known } = browser;
  return [
    scriptTool({
      name: "tabs_list",
      description: "All open tabs.",
      parameters: obj({}),
      returns: arr(TabSchema),
      execute: async () => (await chrome.tabs.query({})).map(tabInfo),
    }),
    scriptTool({
      name: "tabs_current",
      description: "The tab the user is looking at.",
      parameters: obj({}),
      returns: nullable(TabSchema),
      execute: async () => {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        return tab ? tabInfo(tab) : null;
      },
    }),
    scriptTool({
      name: "tabs_open",
      description: "Open a new tab and wait for it to load. Pass its id as tabId to page tools.",
      parameters: obj({ url: str(), active: opt(bool()) }),
      returns: TabSchema,
      execute: async ({ url, active = true }, { signal, ask }) => {
        assertControllable(url);
        const [current] = await chrome.tabs.query({ active: true, currentWindow: true });
        await approveNavigation(sites, known, ask, current?.url, url);
        // A blank tab Chrome opens has an opaque origin, unlike one a Relay page opens, so this
        // one is attached without the check that refuses about:blank.
        const tab = await chrome.tabs.create({ url: "about:blank", active });
        if (tab.id === undefined) throw new Error("Chrome did not return the new tab");
        await (await attach(tabs, tab.id, signal)).goto(url, { signal });
        return tabInfo(await chrome.tabs.get(tab.id));
      },
    }),
    scriptTool({
      name: "tabs_activate",
      description: "Bring a tab to the front.",
      parameters: obj({ tabId: int() }),
      execute: async ({ tabId }) => {
        const tab = await chrome.tabs.update(tabId, { active: true });
        if (tab) await chrome.windows.update(tab.windowId, { focused: true });
      },
    }),
    scriptTool({
      name: "tabs_close",
      description: "Close a tab.",
      parameters: obj({ tabId: int() }),
      execute: ({ tabId }) => chrome.tabs.remove(tabId),
    }),

    scriptTool({
      name: "page_snapshot",
      description:
        "A compact text view of the page: headings, text, and interactive elements labelled with refs such as [e12]. Refs go stale after a navigation or a new snapshot.",
      parameters: obj({
        within: opt(str({ description: "CSS selector that scopes the snapshot." })),
        interactiveOnly: opt(bool()),
        maxChars: opt(int({ description: "Default 12000." })),
        tabId: TabId,
      }),
      execute: ({ tabId, ...options }, { signal }) =>
        withPage(browser, signal, tabId, (target) => target.evaluate(snapshotInPage, options)),
    }),
    scriptTool({
      name: "page_goto",
      description: "Navigate and wait for the page to load.",
      parameters: obj({ url: str(), tabId: TabId }),
      returns: obj({ url: str(), title: str() }),
      execute: async ({ url, tabId }, { signal, ask }) => {
        assertControllable(url);
        return withPage(browser, signal, tabId, async (target, signal) => {
          await approveNavigation(sites, known, ask, target.url(), url);
          await target.goto(url, { signal });
          return { url: target.url(), title: await target.title() };
        });
      },
    }),
    scriptTool({
      name: "page_click",
      description: "Click an element.",
      parameters: obj({ ...Target, navigation: Navigation }),
      execute: (input, { signal, ask }) =>
        act(
          browser,
          input,
          signal,
          async (handle) => {
            const { x, y } = await pointAt(handle);
            await handle.frame.page().mouse.click(x, y);
          },
          async (handle, target) => {
            const info = await describe(handle);
            if (info.submits) {
              await approveOn(browser, ask, target, handle, "Submit", `click “${info.label}”`);
            }
          },
        ),
    }),
    scriptTool({
      name: "page_fill",
      description: "Replace the value of a text field, select, or contenteditable element.",
      parameters: obj({ ...Target, text: str() }),
      execute: (input, { signal, ask }) =>
        act(
          browser,
          input,
          signal,
          async (handle, signal) => {
            await assertFits(handle, input.text);
            // Puppeteer fills these by clicking them its own way, which hangs in a background tab.
            if (
              await handle.evaluate(
                (el) =>
                  el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio"),
              )
            ) {
              throw new Error("This is a checkbox or radio button: click it with page_click.");
            }
            // Without the checks that wait for a rendered frame, which never comes in a background
            // tab. Filling focuses the field and types, so it needs no scrolling.
            await handle
              .asLocator()
              .setEnsureElementIsInTheViewport(false)
              .setWaitForStableBoundingBox(false)
              .fill(input.text, { signal });
          },
          (handle, target) => approveTyping(browser, ask, target, handle, input.text),
        ),
    }),
    scriptTool({
      name: "page_type",
      description: "Type text into an element, after its current value.",
      parameters: obj({ ...Target, text: str() }),
      execute: (input, { signal, ask }) =>
        act(
          browser,
          input,
          signal,
          async (handle) => {
            await assertFits(handle, input.text);
            await handle.type(input.text);
          },
          (handle, target) => approveTyping(browser, ask, target, handle, input.text),
        ),
    }),
    scriptTool({
      name: "page_press",
      description:
        'Press a key such as "Enter", "Tab" or "ArrowDown", or a combination such as "ControlOrMeta+A" (Command on macOS, Control elsewhere), on an element, or on the focused element when no target is given.',
      parameters: obj({ ...Target, key: str(), navigation: Navigation }),
      execute: (input, { signal, ask }) => {
        const enter = pressesKey(input.key, "Enter");
        const space = pressesKey(input.key, "Space");
        /** Pressing Enter in a field or on a button, or Space on one, can submit or send. */
        const check = async (handle: ElementHandle<Element>, target: Page) => {
          if (!enter && !space) return;
          const info = await describe(handle);
          if (info.submits || (enter && info.editable && !info.search)) {
            const where = info.editable ? `in “${info.label}”` : `on “${info.label}”`;
            await approveOn(browser, ask, target, handle, "Submit", `press ${input.key} ${where}`);
          }
        };
        if (input.ref || input.selector) {
          return act(
            browser,
            input,
            signal,
            async (handle) => {
              await handle.focus();
              await pressKeys(handle.frame.page().keyboard, input.key);
            },
            check,
          );
        }
        return withPage(browser, signal, input.tabId, async (target, signal) => {
          if (enter || space) {
            const focused = await target.evaluateHandle(
              () => document.activeElement ?? document.body,
            );
            const handle = focused.asElement() as ElementHandle<Element> | null;
            try {
              if (handle) await check(handle, target);
            } finally {
              await focused.dispose();
            }
          }
          if (!input.navigation) return pressKeys(target.keyboard, input.key);
          await Promise.all([
            target.waitForNavigation({ signal }),
            pressKeys(target.keyboard, input.key),
          ]);
        });
      },
    }),
    scriptTool({
      name: "page_upload",
      description:
        'Upload a file the user attached into a file upload field, as if they had picked it. Target the <input type="file">, or the button or label that opens it.',
      parameters: obj({
        ...Target,
        name: str({ description: 'The attached file\'s name, e.g. "resume.pdf".' }),
      }),
      execute: async (input, { signal, files, ask }) => {
        const file = await files.get(input.name);
        if (!file) {
          const names = await files.names();
          throw new Error(
            names.length > 0
              ? `No attached file is named "${input.name}". Attached: ${names.join(", ")}.`
              : "The user has not attached any files. Ask them to attach the file to a message.",
          );
        }
        const upload = {
          name: file.name,
          type: file.type,
          data: new Uint8Array(await file.arrayBuffer()).toBase64(),
        };
        return act(
          browser,
          input,
          signal,
          async (handle) => {
            const error = await handle.evaluate(uploadInPage, upload);
            if (error) throw new Error(error);
          },
          (handle, target) =>
            approveOn(browser, ask, target, handle, "Upload", `upload “${file.name}”`),
        );
      },
    }),
    scriptTool({
      name: "page_select",
      description: "Choose options of a <select> by value. Returns the selected values.",
      parameters: obj({ ...Target, values: arr(str()) }),
      returns: arr(str()),
      execute: (input, { signal }) =>
        act(browser, input, signal, (handle) => handle.select(...input.values)),
    }),
    scriptTool({
      name: "page_hover",
      description: "Move the mouse over an element.",
      parameters: obj(Target),
      execute: (input, { signal }) =>
        act(browser, input, signal, async (handle) => {
          const { x, y } = await pointAt(handle);
          await handle.frame.page().mouse.move(x, y);
        }),
    }),
    scriptTool({
      name: "page_evaluate",
      description:
        "Evaluate a JavaScript expression in the page and return its JSON value. Promises are awaited. Use an IIFE for statements: (() => { ... })().",
      parameters: obj({ expression: str(), tabId: TabId }),
      returns: unknown(),
      execute: ({ expression, tabId }, { signal, ask }) =>
        withPage(browser, signal, tabId, async (target) => {
          // Page JavaScript can do anything a click or a keypress can, so it needs approval too.
          const url = target.url();
          const site = siteOf(url);
          const asked = await approve(sites, ask, {
            url,
            header: "Run script",
            action: `run its own JavaScript on ${site}, which can read and change anything there`,
          });
          if (asked && target.url() !== url) {
            throw new Error(
              "The page changed while the user was deciding, so nothing was done. Try again on the page as it is now.",
            );
          }
          return target.evaluate(expression);
        }),
    }),
    scriptTool({
      name: "page_wait_for",
      description:
        "Wait until a selector matches a visible element, or for the next navigation. Default timeout 30000ms.",
      parameters: obj({
        selector: opt(str()),
        navigation: opt(bool()),
        timeoutMs: opt(int()),
        tabId: TabId,
      }),
      execute: ({ selector, navigation, timeoutMs, tabId }, { signal }) =>
        withPage(browser, signal, tabId, async (target, signal) => {
          if (selector) {
            await (
              await target.waitForSelector(selector, { visible: true, timeout: timeoutMs, signal })
            )?.dispose();
          } else if (navigation) {
            await target.waitForNavigation({ timeout: timeoutMs, signal });
          } else {
            throw new Error("Pass a selector or navigation: true.");
          }
        }),
    }),
    scriptTool({
      name: "page_screenshot",
      description:
        "Capture the viewport, the full page, or one element, as an image block. Show it to yourself with image(block). Prefer page_snapshot() or page_evaluate() for reading text.",
      parameters: obj({ ...Target, fullPage: opt(bool()) }),
      returns: Image,
      execute: ({ ref, selector, tabId, fullPage }, { signal }): Promise<ImageContent> =>
        withPage(browser, signal, tabId, async (target, signal) => {
          const options = { type: "jpeg", quality: 70, encoding: "base64" } as const;
          // In a background tab, Chrome sometimes produces no frame to capture (after a mouse
          // move, for one) until the tab is brought to the front.
          const capture = (work: Promise<string>) =>
            within(
              work,
              SCREENSHOT_TIMEOUT_MS,
              "Chrome produced no frame to capture, probably because the tab is in the background. Bring it to the front with tools.tabs_activate({ tabId }) and retry, or read the page with page_snapshot().",
            );
          let data: string;
          if (ref || selector) {
            const handle = await element(target, { ref, selector }, signal);
            try {
              await scrollIntoView(handle);
              const elementOptions: ElementScreenshotOptions & typeof options = {
                ...options,
                scrollIntoView: false,
              };
              data = await capture(handle.screenshot(elementOptions));
            } finally {
              await handle.dispose();
            }
          } else {
            data = await capture(target.screenshot({ ...options, fullPage }));
          }
          return { type: "image", data, mimeType: "image/jpeg" };
        }),
    }),
    scriptTool({
      name: "sleep",
      description: "Wait for some milliseconds, e.g. for a page to settle.",
      parameters: obj({ ms: int({ minimum: 0, maximum: 60_000 }) }),
      execute: ({ ms }, { signal }) =>
        new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, ms);
          signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
        }),
    }),
  ];
}
