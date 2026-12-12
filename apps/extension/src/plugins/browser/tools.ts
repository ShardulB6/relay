import type { ImageContent } from "@earendil-works/pi-ai";
import { arr, bool, int, lit, nullable, obj, opt, str, unknown } from "@earendil-works/pi-schema";
import type {
  ElementHandle,
  ElementScreenshotOptions,
  Frame,
  JSHandle,
  Keyboard,
  KeyInput,
  Page,
} from "puppeteer-core/lib/puppeteer/puppeteer-core-browser.js";

import { errorMessage } from "../../core/errors.ts";
import { confirmAction, scriptTool, type Tool, type ToolOptions } from "../../core/plugin.ts";
import {
  approve,
  approveNavigation,
  approveReading,
  isReadable,
  assertNotBlocked,
  blockedError,
  clip,
  isBlocked,
  describeInPage,
  focusedInPage,
  frameError,
  hitInPage,
  relatedInPage,
  secretError,
  type ElementInfo,
  type KnownSites,
} from "./approval.ts";
import { siteOf, type SitePolicies } from "./sites.ts";
import { resolveRefInPage, snapshotInPage } from "./snapshot.ts";
import {
  activeTab,
  tabInfo,
  TabSchema,
  type AttachedTabs,
  type OpenedTabs,
  type TabInfo,
} from "./tabs.ts";

/** What the browser tools work with. */
export interface Browser {
  tabs: AttachedTabs;
  /** Tabs Relay opened and the limit on how many it may have open at once. */
  opened: OpenedTabs;
  /** The user's policy for each site. */
  sites: SitePolicies;
  /** Sites the user named, which scripts may go to without asking. */
  known: KnownSites;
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
    throw new Error("Not a valid URL.");
  }
  if (protocol === "http:" || protocol === "https:") return;
  // Not the whole URL, which for a file can hold the user's name or a document's.
  throw new Error(
    `A ${protocol} page cannot be controlled: scripts can only control http(s) pages. Open one with tools.tabs_open({ url }).`,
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
  const tab = await activeTab();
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

/** What a tool call gives the helpers below. */
type Call = Pick<ToolOptions, "signal" | "ask">;

/**
 * Run `action` on the tab's page, once the user lets Relay read its site. Its signal also aborts
 * when Chrome detaches from the tab, and an action that fails after that reports why the tab was
 * lost.
 */
async function withPage<T>(
  browser: Browser,
  { signal, ask }: Call,
  tabId: number | undefined,
  action: (target: Page, signal: AbortSignal, tabId: number) => Promise<T>,
): Promise<T> {
  const { tabs, sites, known } = browser;
  const id = tabId ?? (await activeTabId());
  // Checked before attaching, and again after: the tab may have navigated since it was attached.
  await approveTab(browser, ask, id, assertControllable);
  const target = await attach(tabs, id, signal);
  assertControllable(target.url());
  await approveReading(sites, known, ask, target.url());
  // The tab may have gone elsewhere while the user decided. The URL is read once, so the site
  // recorded is the one checked.
  const url = target.url();
  await assertReadable(browser, url);
  // The user let Relay read it there, so a tab Relay opened stays theirs there next message.
  browser.opened.went(id, siteOf(url));
  const lost = tabs.lost(id);
  try {
    return await action(target, AbortSignal.any([signal, lost]), id);
  } catch (error) {
    if (lost.aborted && !signal.aborted) throw lost.reason;
    throw error;
  }
}

/**
 * Ask to read the sites tab `id` is on, then check it is still on readable ones: it may have gone
 * elsewhere while the user decided. `check` runs on each of its URLs first; pages on no site,
 * such as a new tab page, are not asked about.
 */
async function approveTab(
  browser: Browser,
  ask: ToolOptions["ask"],
  id: number,
  check: (url: string) => void,
): Promise<void> {
  const sites = async () => {
    const tab = await chrome.tabs.get(id);
    return [tab.url, tab.pendingUrl].filter((url): url is string => {
      if (!url) return false;
      check(url);
      return /^https?:/.test(url);
    });
  };
  for (const url of await sites()) {
    await approveReading(browser.sites, browser.known, ask, url);
  }
  for (const url of await sites()) await assertReadable(browser, url);
}

/** The error a tool fails with when its tab went elsewhere before it was done. */
function pageChangedError(): Error {
  return new Error(
    "The tab went to another page in the meantime, so nothing was done or returned. Take a new snapshot and try again.",
  );
}

/** Fail unless `url` is a page scripts may read without asking. */
async function assertReadable({ sites, known }: Browser, url: string): Promise<void> {
  assertControllable(url);
  await assertNotBlocked(sites, url);
  if (!(await isReadable(sites, known, url))) throw pageChangedError();
}

/**
 * Fail unless the tab is still on a site scripts may read without asking: it may have navigated
 * since the user let Relay read it.
 */
function assertStillReadable(browser: Browser, target: Page): Promise<void> {
  return assertReadable(browser, target.url());
}

/**
 * What `read` reads from the tab, once the tab is still on a site scripts may read: it may have
 * navigated while it was read, as when waiting for an element.
 */
async function readFrom<T>(browser: Browser, target: Page, read: Promise<T>): Promise<T> {
  const result = await read;
  await assertStillReadable(browser, target);
  return result;
}

/**
 * Wait for `selector` in the tab. Whether it matches, and how soon, says something about the
 * page, so the wait ends as soon as the tab goes to a site scripts may not read, and fails then
 * however it ended.
 */
async function waitInPage(
  browser: Browser,
  target: Page,
  selector: string,
  options: { visible?: boolean; timeout?: number; signal: AbortSignal },
): Promise<ElementHandle<Element> | null> {
  const left = new AbortController();
  const navigated = (frame: Frame) => {
    if (frame !== target.mainFrame()) return;
    assertStillReadable(browser, target).catch((error: unknown) => left.abort(error));
  };
  target.on("framenavigated", navigated);
  let found: ElementHandle<Element> | null = null;
  let failure: { error: unknown } | undefined;
  try {
    found = await target.waitForSelector(selector, {
      ...options,
      signal: AbortSignal.any([options.signal, left.signal]),
    });
  } catch (error) {
    failure = { error };
  } finally {
    target.off("framenavigated", navigated);
  }
  try {
    await assertStillReadable(browser, target);
  } catch (error) {
    await found?.dispose();
    throw error;
  }
  if (failure) throw failure.error;
  return found;
}

async function element(
  browser: Browser,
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
  if (!selector) throw new Error("Pass a ref or a selector.");
  // Without `hidden`, this resolves to the element or throws when it times out.
  return (await waitInPage(browser, target, selector, { timeout: 10_000, signal }))!;
}

/**
 * Typing a line break into a single-line field presses Enter, which submits its form. The field
 * could not hold the line break anyway.
 */
async function assertFits(handle: ElementHandle<Element>, text: string): Promise<void> {
  if (!/[\r\n]/.test(text)) return;
  if (await handle.evaluate((el) => el instanceof HTMLInputElement)) throw singleLineError();
}

function singleLineError(): Error {
  return new Error(
    "This is a single-line field: typing a line break into it presses Enter, which can submit the form. Join the lines with a separator instead, and use page_press to press Enter on purpose.",
  );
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
  const split = splitCombo(combo);
  const key = split.key as KeyInput;
  const mac = navigator.platform.startsWith("Mac");
  const modifiers = split.modifiers.map((part) => {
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

/** Do `action`, and with `navigation`, wait for the navigation it causes. */
async function navigating<T>(
  target: Page,
  navigation: boolean | undefined,
  signal: AbortSignal,
  action: () => Promise<T>,
): Promise<T> {
  if (!navigation) return action();
  const [, result] = await Promise.all([target.waitForNavigation({ signal }), action()]);
  return result;
}

/**
 * Run `action` on the targeted element, optionally waiting for the navigation it causes. `check`
 * runs first, without that wait, for approvals: the navigation must not time out while the user
 * decides.
 */
function act<T>(
  browser: Browser,
  input: { ref?: string; selector?: string; tabId?: number; navigation?: boolean },
  call: Call,
  action: (handle: ElementHandle<Element>, signal: AbortSignal) => Promise<T>,
  check?: (handle: ElementHandle<Element>, target: Page) => Promise<void>,
): Promise<T> {
  return withPage(browser, call, input.tabId, async (target, signal) => {
    const handle = await element(browser, target, input, signal);
    try {
      await check?.(handle, target);
      return await navigating(target, input.navigation, signal, () => action(handle, signal));
    } finally {
      await handle.dispose();
    }
  });
}

/** What the targeted element is, as far as approvals go. */
function describe(handle: ElementHandle<Element>): Promise<ElementInfo> {
  return handle.evaluate(describeInPage);
}

/** The element an in-page function found, or null. */
async function elementOf(found: JSHandle<Element | null>): Promise<ElementHandle<Element> | null> {
  const element = found.asElement() as ElementHandle<Element> | null;
  if (!element) await found.dispose();
  return element;
}

/** Whether `other` is `handle` or inside it, or with `ancestorsToo`, contains it. */
function related(
  handle: ElementHandle<Element>,
  other: ElementHandle<Element>,
  ancestorsToo = false,
): Promise<boolean> {
  return handle.evaluate(relatedInPage, other, ancestorsToo);
}

/**
 * Have the user approve `action` on the page, unless the site's policy decides. The page may
 * change while they decide, so it must still be the same page afterwards, and `unchanged` must
 * still hold.
 */
async function approveOn(
  { sites }: Browser,
  ask: ToolOptions["ask"],
  target: Page,
  header: string,
  action: string,
  unchanged: () => Promise<boolean>,
): Promise<void> {
  const url = target.url();
  const asked = await approve(sites, ask, { url, header, action: `${action} on ${siteOf(url)}` });
  if (asked && (target.url() !== url || !(await unchanged()))) {
    throw new Error(
      "The page changed while the user was deciding, so nothing was done. Take a new snapshot and try again.",
    );
  }
}

/** Whether two handles are for the same element. */
function same(handle: ElementHandle<Element>, other: ElementHandle<Element>): Promise<boolean> {
  return handle.evaluate((el, before) => el === before, other);
}

/** Whether the element is still in the page. */
const connected = (handle: ElementHandle<Element>) => () => handle.evaluate((el) => el.isConnected);

/**
 * Where to click `handle`, once the user approves a click that submits. The mouse clicks whatever
 * is on top at that point, so that is what gets checked: the element itself, something inside
 * it, or the control around it, never a popup or frame covering it.
 */
async function approveClick(
  browser: Browser,
  ask: ToolOptions["ask"],
  target: Page,
  handle: ElementHandle<Element>,
): Promise<{ x: number; y: number }> {
  const aim = async () => {
    const point = await pointAt(handle);
    const hit = await elementOf(await target.evaluateHandle(hitInPage, point.x, point.y));
    if (hit && (await related(handle, hit, true))) return { point, hit };
    await hit?.dispose();
    throw new Error(
      "Something else is on top of that element, such as a popup, banner or overlay, so a click would land on it instead. Take a new snapshot, close what covers it, and try again.",
    );
  };
  const first = await aim();
  try {
    const info = await describe(first.hit);
    if (info.frame) throw frameError();
    let { point } = first;
    if (info.submits) {
      await approveOn(browser, ask, target, "Submit", `click “${info.label}”`, async () => {
        const again = await aim().catch(() => undefined);
        if (!again) return false;
        point = again.point;
        try {
          return await same(again.hit, first.hit);
        } finally {
          await again.hit.dispose();
        }
      });
    }
    return point;
  } finally {
    await first.hit.dispose();
  }
}

/** Typing line breaks into a field where Enter may send what it holds, such as a chat box. */
function approveLineBreaks(
  browser: Browser,
  ask: ToolOptions["ask"],
  target: Page,
  info: ElementInfo,
  unchanged: () => Promise<boolean>,
): Promise<void> {
  return approveOn(
    browser,
    ask,
    target,
    "Send",
    `type text with line breaks into “${info.label}”, where Enter may send it,`,
    unchanged,
  );
}

/** Typing into a field with page_fill: never a secret, and approved when its line breaks may send it. */
async function approveFill(
  browser: Browser,
  ask: ToolOptions["ask"],
  target: Page,
  handle: ElementHandle<Element>,
  text: string,
): Promise<void> {
  const info = await describe(handle);
  if (info.frame) throw frameError();
  if (info.secret) throw secretError(info.secret);
  if (/[\r\n]/.test(text) && info.multiline && !info.search) {
    await approveLineBreaks(browser, ask, target, info, connected(handle));
  }
}

/** What a key combination does, as far as approvals go. */
interface Keys {
  /** Enter, which submits a form or sends a message. Puppeteer types "\r" and "\n" as Enter. */
  enter: boolean;
  /** Space, which presses a button. */
  space: boolean;
  shift: boolean;
  /** Types, deletes or pastes, rather than only moving the focus or the cursor. */
  edits: boolean;
}

const MOVES = new Set([
  "Tab",
  "Escape",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Home",
  "End",
  "PageUp",
  "PageDown",
  ...MODIFIERS,
]);

/** A combination such as "Control+A" as its modifiers and key. */
function splitCombo(combo: string): { modifiers: string[]; key: string } {
  const parts = combo.split("+");
  // A "+" key splits into two empty parts: "Control++" is Control and "+".
  if (combo.endsWith("+")) parts.splice(-2, 2, "+");
  const key = parts.pop() ?? "";
  return { modifiers: parts, key };
}

function keysOf(combo: string): Keys {
  const { modifiers, key } = splitCombo(combo);
  const enter = ["Enter", "NumpadEnter", "\r", "\n"].includes(key);
  return {
    enter,
    space: key === " " || key === "Space",
    shift: modifiers.includes("Shift"),
    edits: !enter && !MOVES.has(key),
  };
}

/**
 * Focus `handle`, or keep the focus where it is without one, and return the element keys will go
 * to. Focusing an element that cannot take the focus does nothing, so with `strict` the keys must
 * go to the element itself, or to something inside it.
 */
async function focusFor(
  target: Page,
  handle: ElementHandle<Element> | undefined,
  strict: boolean,
): Promise<ElementHandle<Element>> {
  if (handle) await handle.focus();
  const focused = await elementOf(await target.evaluateHandle(focusedInPage));
  if (!focused) throw new Error("Nothing on the page has the keyboard focus.");
  if (handle && strict && !(await related(handle, focused))) {
    await focused.dispose();
    throw new Error(
      "That element cannot take the keyboard focus, so the keys would go to another element. Target the field or button itself.",
    );
  }
  return focused;
}

/** Whether the keyboard focus is still on `focused`. */
const stillFocused = (target: Page, focused: ElementHandle<Element>) => async () => {
  const now = await elementOf(await target.evaluateHandle(focusedInPage));
  if (!now) return false;
  try {
    return await same(now, focused);
  } finally {
    await now.dispose();
  }
};

/**
 * Pressing `keys` on the focused element: Enter or Space on a button that submits, or Enter in a
 * field, is approved first. Never into a secret field, and never into a frame, which Relay
 * cannot see inside.
 */
async function approveKeys(
  browser: Browser,
  ask: ToolOptions["ask"],
  target: Page,
  focused: ElementHandle<Element>,
  keys: Keys,
  combo: string,
): Promise<void> {
  if (!keys.enter && !keys.space && !keys.edits) return;
  const info = await describe(focused);
  if (info.frame) throw frameError();
  if (info.secret && keys.edits) throw secretError(info.secret);
  // Shift+Enter adds a line in a multi-line field, but still submits anywhere else.
  const sends =
    ((keys.enter || keys.space) && info.submits) ||
    (keys.enter && info.editable && !info.search && !(keys.shift && info.multiline));
  if (!sends) return;
  const where = info.editable ? `in “${info.label}”` : `on “${info.label}”`;
  await approveOn(
    browser,
    ask,
    target,
    "Submit",
    `press ${combo} ${where}`,
    stillFocused(target, focused),
  );
}

/**
 * Typing `text` with page_type: only into a text field, never a secret one or one in a frame,
 * and approved when its line breaks may send it.
 */
async function approveTyping(
  browser: Browser,
  ask: ToolOptions["ask"],
  target: Page,
  focused: ElementHandle<Element>,
  text: string,
): Promise<void> {
  const info = await describe(focused);
  if (info.frame) throw frameError();
  if (!info.editable) {
    throw new Error(
      `“${info.label}” is not a text field: typing into it would press its keys, such as Enter or Space on a button. Use page_click or page_press instead.`,
    );
  }
  if (info.secret) throw secretError(info.secret);
  if (!/[\r\n]/.test(text)) return;
  if (!info.multiline) throw singleLineError();
  // Enter in a chat box sends the message, and a line break is typed as Enter.
  if (info.search) return;
  await approveLineBreaks(browser, ask, target, info, stillFocused(target, focused));
}

/**
 * A page as scripts see it. A blocked site's pages show no title or URL, which can say who the
 * user is. Other pages show only their site until the user names it or lets Relay read it: their
 * titles and addresses can hold the subject of an email or a document's name.
 */
async function shownPage(
  { sites, known }: Pick<Browser, "sites" | "known">,
  page: { url: string; title: string },
): Promise<{ url: string; title: string }> {
  if (await isBlocked(sites, page.url)) return { title: "", url: "(blocked by the user)" };
  if (!URL.canParse(page.url)) return { ...page, title: "" };
  if (await isReadable(sites, known, page.url)) return page;
  const { protocol, host } = new URL(page.url);
  return { title: "", url: `${protocol}//${host}/` };
}

async function shownTab(
  browser: Pick<Browser, "sites" | "known">,
  tab: chrome.tabs.Tab,
): Promise<TabInfo> {
  const info = tabInfo(tab);
  return { ...info, ...(await shownPage(browser, info)) };
}

/**
 * What the agent is told about the tab the user is on when they send a message. Its site is
 * theirs, so scripts may read it without asking, unless Relay opened the tab: a redirect may have
 * left it on a site the user never let Relay read, and they may be replying without looking.
 */
export async function activeTabContext(
  browser: Pick<Browser, "opened" | "sites" | "known">,
): Promise<string | undefined> {
  const tab = await activeTab();
  if (!tab) return undefined;
  if (await isBlocked(browser.sites, tab.url)) {
    // Its title and URL can say who the user is.
    return "Active tab: a site the user has blocked Relay on.";
  }
  const site = tab.url && /^https?:/.test(tab.url) ? siteOf(tab.url) : undefined;
  const theirs =
    tab.id === undefined ||
    !browser.opened.has(tab.id) ||
    (site !== undefined && browser.opened.wentTo(tab.id, site));
  if (theirs && site) browser.known.add(site);
  const { title, url } = await shownTab(browser, tab);
  return `Active tab: "${title}" at ${url || "(unknown URL)"}`;
}

/** Fail on a tab the user blocked: scripts may not even bring it to the front or close it. */
async function assertTabNotBlocked(sites: SitePolicies, tabId: number): Promise<void> {
  const tab = await chrome.tabs.get(tabId);
  for (const url of [tab.url, tab.pendingUrl]) {
    if (url && (await isBlocked(sites, url))) throw blockedError(siteOf(url));
  }
}

/** The tools scripts use to inspect and control the user's tabs. */
export function browserTools(browser: Browser): Tool[] {
  const { tabs, opened, sites, known } = browser;
  return [
    scriptTool({
      name: "tabs_list",
      description:
        "All open tabs. A tab on a site the user has not named or let Relay read shows only its site, without its title or path.",
      parameters: obj({}),
      returns: arr(TabSchema),
      execute: async () =>
        Promise.all((await chrome.tabs.query({})).map((tab) => shownTab(browser, tab))),
    }),
    scriptTool({
      name: "tabs_current",
      description: "The tab the user is looking at.",
      parameters: obj({}),
      returns: nullable(TabSchema),
      execute: async () => {
        const tab = await activeTab();
        return tab ? shownTab(browser, tab) : null;
      },
    }),
    scriptTool({
      name: "tabs_open",
      description: "Open a new tab and wait for it to load. Pass its id as tabId to page tools.",
      parameters: obj({ url: str(), active: opt(bool()) }),
      returns: TabSchema,
      execute: async ({ url, active = true }, { signal, ask }) => {
        assertControllable(url);
        // Check before reserving a slot so a blocked site reports "blocked" rather than "limit reached".
        await assertNotBlocked(sites, url);
        const slot = await opened.reserve();
        let createdId: number | undefined;
        try {
          await approveNavigation(sites, known, ask, url);
          signal.throwIfAborted();
          // A blank tab Chrome opens has an opaque origin, unlike one a Relay page opens, so this
          // one is attached without the check that refuses about:blank.
          const tab = await chrome.tabs.create({ url: "about:blank", active });
          if (tab.id === undefined) throw new Error("Chrome did not return the new tab");
          createdId = tab.id;
          const page = await attach(tabs, tab.id, signal);
          await page.goto(url, { signal });
          // A redirect may have ended on a blocked site, or one the user has not let Relay read.
          await assertNotBlocked(sites, page.url());
          const info = await shownTab(browser, await chrome.tabs.get(tab.id));
          slot.opened(tab.id);
          opened.went(tab.id, siteOf(url));
          return info;
        } catch (error) {
          slot.release();
          if (createdId !== undefined) await chrome.tabs.remove(createdId).catch(() => {});
          throw error;
        }
      },
    }),
    scriptTool({
      name: "tabs_activate",
      description:
        "Bring a tab to the front. A tab on a site the user has not named or let Relay read asks them first.",
      parameters: obj({ tabId: int() }),
      execute: async ({ tabId }, { ask }) => {
        await assertTabNotBlocked(sites, tabId);
        // The user's next message makes the site of the tab in front theirs, readable unasked.
        await approveTab(browser, ask, tabId, () => {});
        const tab = await chrome.tabs.update(tabId, { active: true });
        if (tab) await chrome.windows.update(tab.windowId, { focused: true });
      },
    }),
    scriptTool({
      name: "tabs_close",
      description: "Close a tab. Closing a tab Relay did not open asks the user first.",
      parameters: obj({ tabId: int() }),
      execute: async ({ tabId }, { ask }) => {
        await assertTabNotBlocked(sites, tabId);
        if (!opened.has(tabId)) {
          // The user's own tab, which may hold unsaved work.
          const tab = await chrome.tabs.get(tabId);
          const url = tab.url || tab.pendingUrl || "";
          const title = clip(tab.title || url || `tab ${tabId}`, 80);
          const site = /^https?:/.test(url) ? siteOf(url) : undefined;
          // No "Always allow": that would let Relay do anything on the site, not only close it.
          if (!site || (await sites.policy(url)) !== "allow") {
            await confirmAction(ask, {
              header: "Close tab",
              question: `Allow Relay to close your tab “${title}”${site ? ` on ${site}` : ""}?`,
            });
          }
          // The user allowed closing that page, not whatever the tab went to while they decided.
          const now = await chrome.tabs.get(tabId);
          if (now.url !== tab.url || now.pendingUrl !== tab.pendingUrl) throw pageChangedError();
          await assertTabNotBlocked(sites, tabId);
        }
        await chrome.tabs.remove(tabId);
        opened.closed(tabId);
      },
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
      execute: ({ tabId, ...options }, { signal, ask }) =>
        withPage(browser, { signal, ask }, tabId, (target) =>
          readFrom(browser, target, target.evaluate(snapshotInPage, options)),
        ),
    }),
    scriptTool({
      name: "page_goto",
      description: "Navigate and wait for the page to load.",
      parameters: obj({ url: str(), tabId: TabId }),
      returns: obj({ url: str(), title: str() }),
      execute: async ({ url, tabId }, { signal, ask }) => {
        assertControllable(url);
        return withPage(browser, { signal, ask }, tabId, async (target, signal, id) => {
          const from = target.url();
          await approveNavigation(sites, known, ask, url);
          // Leaving a page the user went to while they decided could lose their work there.
          if (target.url() !== from) throw pageChangedError();
          opened.went(id, siteOf(url));
          await target.goto(url, { signal });
          // A redirect may have ended on a blocked site, or one the user has not let Relay read.
          await assertNotBlocked(sites, target.url());
          const at = target.url();
          const title = await target.title();
          // A redirect while the title was read may have made it another page's.
          return shownPage(browser, { url: target.url(), title: target.url() === at ? title : "" });
        });
      },
    }),
    scriptTool({
      name: "page_click",
      description: "Click an element.",
      parameters: obj({ ...Target, navigation: Navigation }),
      execute: (input, { signal, ask }) => {
        let point: { x: number; y: number } | undefined;
        return act(
          browser,
          input,
          { signal, ask },
          async (handle) => {
            const { x, y } = point ?? (await pointAt(handle));
            await handle.frame.page().mouse.click(x, y);
          },
          async (handle, target) => {
            point = await approveClick(browser, ask, target, handle);
          },
        );
      },
    }),
    scriptTool({
      name: "page_fill",
      description: "Replace the value of a text field, select, or contenteditable element.",
      parameters: obj({ ...Target, text: str() }),
      execute: (input, { signal, ask }) =>
        act(
          browser,
          input,
          { signal, ask },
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
          (handle, target) => approveFill(browser, ask, target, handle, input.text),
        ),
    }),
    scriptTool({
      name: "page_type",
      description: "Type text into an element, after its current value.",
      parameters: obj({ ...Target, text: str() }),
      execute: (input, { signal, ask }) =>
        withPage(browser, { signal, ask }, input.tabId, async (target, signal) => {
          const handle = await element(browser, target, input, signal);
          try {
            // The keys go to whatever has the focus, so that is what gets checked.
            const focused = await focusFor(target, handle, true);
            try {
              await approveTyping(browser, ask, target, focused, input.text);
              await focused.type(input.text);
            } finally {
              await focused.dispose();
            }
          } finally {
            await handle.dispose();
          }
        }),
    }),
    scriptTool({
      name: "page_press",
      description:
        'Press a key such as "Enter", "Tab" or "ArrowDown", or a combination such as "ControlOrMeta+A" (Command on macOS, Control elsewhere), on an element, or on the focused element when no target is given.',
      parameters: obj({ ...Target, key: str(), navigation: Navigation }),
      execute: (input, { signal, ask }) =>
        withPage(browser, { signal, ask }, input.tabId, async (target, signal) => {
          const keys = keysOf(input.key);
          const handle =
            input.ref || input.selector ? await element(browser, target, input, signal) : undefined;
          try {
            // The keys go to whatever has the focus, so that is what gets checked. Keys that
            // only move around may go elsewhere, as when a list handles arrow keys for its items.
            const focused = await focusFor(target, handle, keys.enter || keys.space || keys.edits);
            try {
              await approveKeys(browser, ask, target, focused, keys, input.key);
            } finally {
              await focused.dispose();
            }
            await navigating(target, input.navigation, signal, () =>
              pressKeys(target.keyboard, input.key),
            );
          } finally {
            await handle?.dispose();
          }
        }),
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
          { signal, ask },
          async (handle) => {
            const error = await handle.evaluate(uploadInPage, upload);
            if (error) throw new Error(error);
          },
          (handle, target) =>
            approveOn(browser, ask, target, "Upload", `upload “${file.name}”`, connected(handle)),
        );
      },
    }),
    scriptTool({
      name: "page_select",
      description: "Choose options of a <select> by value. Returns the selected values.",
      parameters: obj({ ...Target, values: arr(str()) }),
      returns: arr(str()),
      execute: (input, { signal, ask }) =>
        act(
          browser,
          input,
          { signal, ask },
          (handle) => handle.select(...input.values),
          async (handle) => {
            // A card's expiry month, say.
            const info = await describe(handle);
            if (info.frame) throw frameError();
            if (info.secret) throw secretError(info.secret);
          },
        ),
    }),
    scriptTool({
      name: "page_hover",
      description: "Move the mouse over an element.",
      parameters: obj(Target),
      execute: (input, { signal, ask }) =>
        act(browser, input, { signal, ask }, async (handle) => {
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
        withPage(browser, { signal, ask }, tabId, async (target) => {
          // Page JavaScript can do anything a click or a keypress can, so it needs approval too.
          await approveOn(
            browser,
            ask,
            target,
            "Run script",
            "run its own JavaScript, which can read and change anything,",
            async () => true,
          );
          await assertStillReadable(browser, target);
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
      execute: ({ selector, navigation, timeoutMs, tabId }, { signal, ask }) =>
        withPage(browser, { signal, ask }, tabId, async (target, signal) => {
          if (selector) {
            await (
              await waitInPage(browser, target, selector, {
                visible: true,
                timeout: timeoutMs,
                signal,
              })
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
      execute: ({ ref, selector, tabId, fullPage }, { signal, ask }): Promise<ImageContent> =>
        withPage(browser, { signal, ask }, tabId, async (target, signal) => {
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
            const handle = await element(browser, target, { ref, selector }, signal);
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
          await assertStillReadable(browser, target);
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
