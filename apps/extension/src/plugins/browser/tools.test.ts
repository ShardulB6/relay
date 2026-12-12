import { afterEach, describe, expect, test, vi } from "vite-plus/test";

import type { AttachedFiles, UserQuestion } from "../../core/plugin.ts";
import { pluginStore } from "../../core/storage.ts";
import {
  describeInPage,
  focusedInPage,
  hitInPage,
  KnownSites,
  type ElementInfo,
} from "./approval.ts";
import { SitePolicies } from "./sites.ts";
import { AttachedTabs, detachedError, OpenedTabs, setMaxOpenTabs } from "./tabs.ts";
import { activeTabContext, browserTools, uploadInPage } from "./tools.ts";

const { connectTab } = vi.hoisted(() => ({ connectTab: vi.fn() }));
vi.mock("puppeteer-core/lib/puppeteer/puppeteer-core-browser.js", () => ({
  ExtensionTransport: { connectTab },
  connect: vi.fn(),
}));

afterEach(() => {
  vi.unstubAllGlobals();
  connectTab.mockReset();
});

const noFiles: AttachedFiles = { names: async () => [], get: async () => undefined };

/** The user approves everything they are asked. */
const allowAll = async (_question: UserQuestion) => ["Allow"];

/** An element no approval is needed for. */
const PLAIN: ElementInfo = {
  label: "Details",
  submits: false,
  editable: false,
  multiline: false,
  search: false,
  frame: false,
};
/** A single-line text field. */
const FIELD: ElementInfo = { ...PLAIN, label: "Name", editable: true };
/** A button that submits an order. */
const ORDER: ElementInfo = { ...PLAIN, label: "Place order", submits: true };

/** The user attached `file`, and nothing else. */
const attached = (file: File): AttachedFiles => ({
  names: async () => [file.name],
  get: async (name) => (name === file.name ? file : undefined),
});

const RELAY_PAGE = "chrome-extension://relay/sidepanel.html";

/** The browser tools over one tab at `url`, whose page has navigated to `pageUrl`. */
function harness(url: string, pageUrl = url, files = noFiles) {
  const keyboard = { down: vi.fn(), press: vi.fn(), up: vi.fn() };
  const mouse = { click: vi.fn(), move: vi.fn() };
  const fill = vi.fn();
  const locator = {
    setEnsureElementIsInTheViewport: vi.fn(() => locator),
    setWaitForStableBoundingBox: vi.fn(() => locator),
    fill,
  };
  // The element in-page functions run on: a text <input> unless a test swaps it.
  class Input {
    type = "text";
    isConnected = true;
    scrollIntoView = vi.fn();
  }
  vi.stubGlobal("HTMLInputElement", Input);
  // What describeInPage reports for the element, which the stand-in elements are too bare for;
  // and what has the focus, and what a click lands on, when not the element itself.
  const target = {
    element: new Input() as object,
    info: FIELD,
    focused: undefined as Other | undefined,
    hit: undefined as Other | null | undefined,
  };
  /** In-page functions get elements for the handles they are passed. */
  const unwrap = (args: unknown[]) =>
    args.map((arg) => (arg === handle ? target.element : arg instanceof Other ? arg.element : arg));
  /** Runs an in-page function on `of`'s element, or reports its info to describeInPage. */
  const evaluateOn = (of: { element: object; info: ElementInfo }) =>
    vi.fn(async (fn: (el: never, ...args: never[]) => unknown, ...args: never[]) =>
      fn === describeInPage ? of.info : fn(of.element as never, ...(unwrap(args) as never[])),
    );
  /** Another element on the page. */
  class Other {
    element = { isConnected: true };
    info: ElementInfo;
    constructor(info: ElementInfo = PLAIN) {
      this.info = info;
    }
    evaluate = evaluateOn(this);
    asElement = () => this;
    dispose = vi.fn();
  }
  const handle = {
    evaluate: evaluateOn(target),
    asLocator: () => locator,
    clickablePoint: vi.fn(async () => ({ x: 10, y: 20 })),
    click: vi.fn(),
    hover: vi.fn(),
    type: vi.fn(),
    focus: vi.fn(),
    select: vi.fn(async (...values: string[]) => values),
    screenshot: vi.fn(async () => "jpeg"),
    dispose: vi.fn(),
    frame: { page: () => ({ keyboard, mouse }) },
  };
  // The page's main frame, and what listens for it to navigate.
  const mainFrame = {};
  const navigatedListeners = new Set<(frame: object) => void>();
  const page = {
    on: vi.fn((_event: "framenavigated", listener: (frame: object) => void) => {
      navigatedListeners.add(listener);
    }),
    off: vi.fn((_event: "framenavigated", listener: (frame: object) => void) => {
      navigatedListeners.delete(listener);
    }),
    mainFrame: () => mainFrame,
    url: () => pageUrl,
    evaluate: vi.fn(async () => "evaluated"),
    goto: vi.fn(async () => null),
    title: vi.fn(async () => "Page"),
    evaluateHandle: vi.fn(async (fn: unknown) => {
      const found =
        fn === focusedInPage
          ? (target.focused ?? handle)
          : fn === hitInPage
            ? target.hit === undefined
              ? handle
              : target.hit
            : handle;
      return { asElement: () => found, dispose: vi.fn() };
    }),
    screenshot: vi.fn<() => Promise<string>>(async () => "jpeg"),
    waitForSelector: vi.fn(async (_selector: string, _options: { signal: AbortSignal }) => handle),
    keyboard,
  };
  const attach = vi.fn<(tabId: number, signal: AbortSignal) => Promise<unknown>>(async () => page);
  const lost = new AbortController();
  const tabs = { page: attach, lost: () => lost.signal } as unknown as AttachedTabs;
  let nextTabId = 2;
  const removedListeners: ((tabId: number) => void)[] = [];
  vi.stubGlobal("chrome", {
    tabs: {
      get: vi.fn(async (id: number) => ({ id, url })),
      create: vi.fn(async () => ({ id: nextTabId++ })),
      update: vi.fn(async (id: number) => ({ id, windowId: 1 })),
      remove: vi.fn(async () => {}),
      query: vi.fn(async () => [{ id: 1, url }]),
      onRemoved: {
        addListener: vi.fn((listener: (tabId: number) => void) => {
          removedListeners.push(listener);
        }),
      },
    },
    windows: { update: vi.fn() },
  });
  const storage = pluginStore("browser");
  const opened = new OpenedTabs(storage);
  const sites = new SitePolicies(storage);
  const known = new KnownSites();
  // What the browser plugin does when the user sends a message: the site they are on is theirs.
  if (URL.canParse(url)) known.add(new URL(url).hostname);
  const ask = vi.fn(allowAll);
  const tools = new Map(
    browserTools({ tabs, opened, sites, known }).map((tool) => [tool.name, tool]),
  );
  const run = (name: string, args: unknown) =>
    tools.get(name)!.execute(args as never, { signal: new AbortController().signal, files, ask });
  const removeTab = (tabId: number) => {
    for (const listener of removedListeners) listener(tabId);
  };
  /** The page goes to `to` by itself, as a page can at any time. */
  const navigate = (to: string) => {
    page.url = () => to;
    for (const listener of navigatedListeners) listener(mainFrame);
  };
  return {
    run,
    page,
    handle,
    target,
    Input,
    Other,
    locator,
    fill,
    keyboard,
    mouse,
    attach,
    lost,
    storage,
    opened,
    sites,
    known,
    ask,
    removeTab,
    navigate,
  };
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
  await expect(web.run("page_evaluate", { expression: "1" })).resolves.toBe("evaluated");
});

test("scripts cannot control about:blank, which a Relay page may have opened", async () => {
  const blank = harness("about:blank");
  await expect(blank.run("page_evaluate", { expression: "1", tabId: 1 })).rejects.toThrow(
    "cannot be controlled",
  );
  expect(blank.attach).not.toHaveBeenCalled();
  await expect(blank.run("page_goto", { url: "about:blank" })).rejects.toThrow(
    "cannot be controlled",
  );

  // tabs_open's own blank tab comes from Chrome, not a Relay page, so it is attached directly.
  await blank.run("tabs_open", { url: "https://example.com/" });
  expect(blank.attach).toHaveBeenCalledWith(2, expect.any(AbortSignal));
  expect(blank.page.goto).toHaveBeenCalledWith("https://example.com/", expect.anything());
});

test("a tool stopped before it attached does not attach after Stop detached every tab", async () => {
  vi.stubGlobal("window", { addEventListener: vi.fn() });
  let showTab!: (tab: Partial<chrome.tabs.Tab>) => void;
  const shown = new Promise((resolve) => (showTab = resolve));
  vi.stubGlobal("chrome", {
    debugger: { onDetach: { addListener: vi.fn() } },
    tabs: {
      get: vi.fn(() => shown),
      onRemoved: { addListener: vi.fn() },
    },
  });
  const storage = pluginStore("browser");
  const tabs = new AttachedTabs();
  const opened = new OpenedTabs(storage);
  const sites = new SitePolicies(storage);
  const evaluate = browserTools({ tabs, opened, sites, known: new KnownSites() }).find(
    (tool) => tool.name === "page_evaluate",
  )!;
  const stop = new AbortController();
  const running = evaluate.execute(
    { expression: "1", tabId: 1 },
    { signal: stop.signal, files: noFiles, ask: allowAll },
  );

  stop.abort(new Error("Stopped"));
  tabs.detachAll(); // What the browser plugin does when the run ends.
  showTab({ id: 1, url: "https://example.com/" });

  await expect(running).rejects.toThrow("Stopped");
  expect(connectTab).not.toHaveBeenCalled();
});

test("an action on a tab Chrome detaches from fails at once with the reason", async () => {
  const web = harness("https://example.com/");
  // Puppeteer would keep waiting for the selector on the detached tab until its own timeout.
  web.page.waitForSelector.mockImplementationOnce(
    (_selector, { signal }) =>
      new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason))),
  );
  const waiting = web.run("page_wait_for", { selector: "#email" });
  await vi.waitFor(() => expect(web.page.waitForSelector).toHaveBeenCalled());
  web.lost.abort(detachedError(1, "target_closed"));
  await expect(waiting).rejects.toThrow("another extension");
});

test("a tab showing another extension's popup is reported as such", async () => {
  const web = harness("https://example.com/");
  web.attach.mockRejectedValue(
    new Error("Cannot access a chrome-extension:// URL of different extension"),
  );
  await expect(web.run("page_snapshot", {})).rejects.toThrow("ask the user to close that popup");
});

test("a line break is never typed into a single-line field, where it would submit the form", async () => {
  const web = harness("https://example.com/");
  const links = "https://github.com/me\nhttps://linkedin.com/in/me";
  await expect(web.run("page_fill", { selector: "#links", text: links })).rejects.toThrow(
    "single-line field",
  );
  await expect(web.run("page_type", { selector: "#links", text: links })).rejects.toThrow(
    "single-line field",
  );
  expect(web.fill).not.toHaveBeenCalled();
  expect(web.handle.type).not.toHaveBeenCalled();

  await web.run("page_fill", { selector: "#links", text: "https://github.com/me" });
  expect(web.fill).toHaveBeenCalledOnce();
  // A multi-line field takes line breaks.
  web.target.element = { scrollIntoView: vi.fn() };
  await web.run("page_fill", { selector: "#bio", text: links });
  expect(web.fill).toHaveBeenLastCalledWith(links, expect.anything());
});

test("clicks, hovers and fills skip the checks that never finish in a background tab", async () => {
  // Puppeteer's own click, hover and fill wait for a rendered frame, and Chrome renders no frames
  // for a tab the user is not looking at.
  const web = harness("https://example.com/");
  const button = new web.Input();
  web.target.element = button;
  await web.run("page_click", { selector: "#go" });
  expect(web.mouse.click).toHaveBeenCalledWith(10, 20);
  // Scrolled into view first, out of any scrolling box or frame hiding it.
  expect(button.scrollIntoView).toHaveBeenCalledWith(expect.objectContaining({ block: "nearest" }));
  expect(button.scrollIntoView.mock.invocationCallOrder[0]).toBeLessThan(
    web.handle.clickablePoint.mock.invocationCallOrder[0]!,
  );
  await web.run("page_hover", { selector: "#go" });
  expect(web.mouse.move).toHaveBeenCalledWith(10, 20);
  expect(web.handle.click).not.toHaveBeenCalled();
  expect(web.handle.hover).not.toHaveBeenCalled();

  await web.run("page_fill", { selector: "#name", text: "Ada" });
  expect(web.locator.setEnsureElementIsInTheViewport).toHaveBeenCalledWith(false);
  expect(web.locator.setWaitForStableBoundingBox).toHaveBeenCalledWith(false);
  expect(web.fill).toHaveBeenCalledWith("Ada", expect.anything());

  // Puppeteer fills a checkbox by clicking it its own way, which would hang.
  web.target.element = Object.assign(new web.Input(), { type: "checkbox" });
  await expect(web.run("page_fill", { selector: "#agree", text: "true" })).rejects.toThrow(
    "page_click",
  );
  expect(web.fill).toHaveBeenCalledOnce();
});

test("a screenshot Chrome cannot render fails instead of stalling the script", async () => {
  vi.useFakeTimers();
  try {
    const web = harness("https://example.com/");
    // What a background tab does when Chrome produces no frame for it.
    web.page.screenshot.mockReturnValue(new Promise(() => {}));
    const shot = expect(web.run("page_screenshot", { tabId: 1 })).rejects.toThrow(
      "tools.tabs_activate",
    );
    await vi.advanceTimersByTimeAsync(10_000);
    await shot;
  } finally {
    vi.useRealTimers();
  }
});

test("page_press holds the modifiers of a key combination", async () => {
  vi.stubGlobal("navigator", { platform: "Linux x86_64" });
  const web = harness("https://example.com/");
  await web.run("page_press", { selector: "#deadline", key: "ControlOrMeta+A" });
  expect(web.handle.focus).toHaveBeenCalled();
  expect(web.keyboard.down).toHaveBeenCalledWith("Control");
  expect(web.keyboard.press).toHaveBeenCalledWith("A", {});
  expect(web.keyboard.up).toHaveBeenCalledWith("Control");

  await web.run("page_press", { key: "Control++" });
  expect(web.keyboard.press).toHaveBeenLastCalledWith("+", {});
  await expect(web.run("page_press", { key: "Ctrl+A" })).rejects.toThrow('Unknown modifier "Ctrl"');

  // Chrome on macOS runs editing shortcuts only when they name their command.
  vi.stubGlobal("navigator", { platform: "MacIntel" });
  await web.run("page_press", { key: "ControlOrMeta+a" });
  expect(web.keyboard.down).toHaveBeenLastCalledWith("Meta");
  expect(web.keyboard.press).toHaveBeenLastCalledWith("a", { commands: ["selectAll"] });
  await web.run("page_press", { key: "Shift+ControlOrMeta+Z" });
  expect(web.keyboard.press).toHaveBeenLastCalledWith("Z", { commands: ["redo"] });
  await web.run("page_press", { key: "Meta+Backspace" });
  expect(web.keyboard.press).toHaveBeenLastCalledWith("Backspace", {
    commands: ["deleteToBeginningOfLine"],
  });
});

test("page_upload puts an attached file into the page's upload field", async () => {
  const resume = new File(["%PDF-1.7"], "resume.pdf", { type: "application/pdf" });
  const web = harness("https://example.com/", undefined, attached(resume));
  // Approvals are tested on their own below.
  await web.sites.set("example.com", "allow");
  web.handle.evaluate.mockResolvedValue(undefined as never);

  await web.run("page_upload", { selector: "#resume", name: "resume.pdf" });
  expect(web.handle.evaluate).toHaveBeenCalledWith(uploadInPage, {
    name: "resume.pdf",
    type: "application/pdf",
    data: btoa("%PDF-1.7"),
  });

  await expect(web.run("page_upload", { selector: "#resume", name: "cv.pdf" })).rejects.toThrow(
    'No attached file is named "cv.pdf". Attached: resume.pdf.',
  );
  // The page reports when there is no upload field at the target.
  web.handle.evaluate.mockResolvedValue("No file upload field there." as never);
  await expect(web.run("page_upload", { selector: "#name", name: "resume.pdf" })).rejects.toThrow(
    "No file upload field there.",
  );
});

test("page_upload asks for the file when the user attached none", async () => {
  const web = harness("https://example.com/");
  await expect(web.run("page_upload", { selector: "#resume", name: "resume.pdf" })).rejects.toThrow(
    "has not attached any files",
  );
  expect(web.attach).not.toHaveBeenCalled();
});

describe("uploadInPage", () => {
  /** Just enough of the DOM for uploadInPage. */
  class Element {
    parentElement: Element | null = null;
    children: Element[] = [];
    constructor(...children: Element[]) {
      for (const child of children) {
        child.parentElement = this;
        this.children.push(child);
      }
    }
    querySelectorAll(): Element[] {
      return this.children.flatMap((child) => [
        ...(child instanceof Input ? [child] : []),
        ...child.querySelectorAll(),
      ]);
    }
  }
  class Input extends Element {
    type = "file";
    files: File[] = [];
    events: string[] = [];
    dispatchEvent(event: Event) {
      this.events.push(event.type);
    }
  }
  class Label extends Element {
    control: Element | null = null;
  }
  class Form extends Element {}
  class Transfer {
    files: File[] = [];
    items = { add: (file: File) => void this.files.push(file) };
  }

  const file = { name: "resume.pdf", type: "application/pdf", data: btoa("%PDF") };
  const upload = (target: Element) => uploadInPage(target as never, file);

  function page(...children: Element[]) {
    const body = new Element(...children);
    vi.stubGlobal("HTMLInputElement", Input);
    vi.stubGlobal("HTMLLabelElement", Label);
    vi.stubGlobal("HTMLFormElement", Form);
    vi.stubGlobal("DataTransfer", Transfer);
    vi.stubGlobal("document", { body });
  }

  test("fills the hidden field beside the button that opens it", async () => {
    const button = new Element();
    const input = new Input();
    page(new Form(new Element(new Element(button), input)));
    expect(upload(button)).toBeUndefined();
    expect(input.files.map((picked) => picked.name)).toEqual(["resume.pdf"]);
    expect(await input.files[0]!.text()).toBe("%PDF");
    expect(input.events).toEqual(["input", "change"]);
  });

  test("fills the field a label is for", () => {
    const input = new Input();
    const label = new Label();
    label.control = input;
    page(new Form(label), new Form(input));
    expect(upload(label)).toBeUndefined();
    expect(input.files).toHaveLength(1);
  });

  test("never reaches another form's field, or guesses between several", () => {
    const button = new Element();
    const elsewhere = new Input();
    page(new Form(new Element(button)), new Form(elsewhere));
    expect(upload(button)).toMatch("No file upload field there");
    expect(elsewhere.files).toHaveLength(0);

    const between = new Element();
    page(new Form(new Element(between, new Input(), new Input())));
    expect(upload(between)).toMatch("Several file upload fields");
  });
});

describe("approvals", () => {
  /** What the user is asked, by question text. */
  const asked = (web: ReturnType<typeof harness>) =>
    web.ask.mock.calls.map(([question]) => question.question);

  test("a blocked site cannot be read or controlled at all", async () => {
    const web = harness("https://mail.example.com/");
    // A site's rule covers its subdomains.
    await web.sites.set("example.com", "block");
    await expect(web.run("page_snapshot", {})).rejects.toThrow("blocked Relay on mail.example.com");
    expect(web.attach).not.toHaveBeenCalled();
    await expect(web.run("tabs_open", { url: "https://example.com/" })).rejects.toThrow(
      "blocked Relay on example.com",
    );
    expect(chrome.tabs.create).not.toHaveBeenCalled();

    // A tab that navigated to a blocked site after it was attached is refused too.
    const navigated = harness("https://news.test/", "https://example.com/inbox");
    await navigated.sites.set("example.com", "block");
    await expect(navigated.run("page_snapshot", {})).rejects.toThrow("blocked");
    expect(navigated.page.evaluate).not.toHaveBeenCalled();
  });

  test("a click that submits waits for the user's approval", async () => {
    const web = harness("https://shop.example.com/cart");
    web.target.info = ORDER;
    await web.run("page_click", { ref: "e4" });
    expect(asked(web)).toEqual(["Allow Relay to click “Place order” on shop.example.com?"]);
    expect(web.mouse.click).toHaveBeenCalledOnce();

    web.ask.mockResolvedValueOnce(["Don't allow"]);
    await expect(web.run("page_click", { ref: "e4" })).rejects.toThrow("did not allow this");
    // What the user wrote instead reaches the agent.
    web.ask.mockResolvedValueOnce(["Wait, use the other card"]);
    await expect(web.run("page_click", { ref: "e4" })).rejects.toThrow(
      'said: "Wait, use the other card"',
    );
    web.ask.mockResolvedValueOnce([]);
    await expect(web.run("page_click", { ref: "e4" })).rejects.toThrow("did not allow this");
    expect(web.mouse.click).toHaveBeenCalledOnce();

    // A click that submits nothing needs no approval.
    web.target.info = PLAIN;
    await web.run("page_click", { ref: "e5" });
    expect(web.ask).toHaveBeenCalledTimes(4);
  });

  test("“Always allow” allows the site from then on", async () => {
    const web = harness("https://shop.example.com/cart");
    web.target.info = ORDER;
    web.ask.mockResolvedValueOnce(["Always allow on shop.example.com"]);
    await web.run("page_click", { ref: "e4" });
    await web.run("page_click", { ref: "e4" });
    expect(web.ask).toHaveBeenCalledOnce();
    expect(web.mouse.click).toHaveBeenCalledTimes(2);
    expect(await web.sites.list()).toEqual({ "shop.example.com": "allow" });
  });

  test("allowing every site asks for nothing, though a site may still ask or block", async () => {
    const web = harness("https://shop.example.com/cart");
    web.target.info = ORDER;
    await web.sites.setDefault("allow");
    await web.run("page_click", { ref: "e4" });
    expect(web.ask).not.toHaveBeenCalled();

    await web.sites.set("shop.example.com", "ask");
    await web.run("page_click", { ref: "e4" });
    expect(web.ask).toHaveBeenCalledOnce();
  });

  test("nothing is done when the page changed while the user decided", async () => {
    const web = harness("https://shop.example.com/cart");
    web.target.info = ORDER;
    // A dialog opened over the button.
    web.ask.mockImplementationOnce(async () => {
      web.target.hit = new web.Other();
      return ["Allow"];
    });
    await expect(web.run("page_click", { ref: "e4" })).rejects.toThrow("page changed");
    expect(web.mouse.click).not.toHaveBeenCalled();

    // The focus moved to another field.
    web.target.hit = undefined;
    web.target.info = FIELD;
    web.ask.mockImplementationOnce(async () => {
      web.target.focused = new web.Other(FIELD);
      return ["Allow"];
    });
    await expect(web.run("page_press", { ref: "e2", key: "Enter" })).rejects.toThrow(
      "page changed",
    );
    expect(web.keyboard.press).not.toHaveBeenCalled();

    // The page navigated.
    web.target.focused = undefined;
    web.ask.mockImplementationOnce(async () => {
      web.page.url = () => "https://shop.example.com/receipt";
      return ["Allow"];
    });
    await expect(web.run("page_press", { ref: "e2", key: "Enter" })).rejects.toThrow(
      "page changed",
    );
    expect(web.keyboard.press).not.toHaveBeenCalled();
  });

  test("a click is checked against what it lands on, not only what it aims at", async () => {
    const web = harness("https://shop.example.com/cart");
    web.target.info = PLAIN;
    // Aimed at the checkout form, it lands on its "Place order" button.
    const button = new web.Other(ORDER);
    Object.assign(button.element, { parentNode: web.target.element });
    web.target.hit = button;
    await web.run("page_click", { selector: "form#checkout" });
    expect(asked(web)).toEqual(["Allow Relay to click “Place order” on shop.example.com?"]);

    // Something on top of it would take the click.
    web.target.hit = new web.Other();
    await expect(web.run("page_click", { ref: "e4" })).rejects.toThrow("on top of that element");
    web.target.hit = null;
    await expect(web.run("page_click", { ref: "e4" })).rejects.toThrow("on top of that element");

    // Relay cannot see what a click inside a frame would do.
    web.target.hit = undefined;
    web.target.info = { ...PLAIN, label: "iframe", frame: true };
    await expect(web.run("page_click", { ref: "e4" })).rejects.toThrow("embedded frame");
    expect(web.mouse.click).toHaveBeenCalledOnce();
  });

  test("keys are checked against the element that has the focus", async () => {
    const web = harness("https://shop.example.com/cart");
    // A target that cannot take the focus leaves it on a field, which would get the keys.
    web.target.info = PLAIN;
    web.target.focused = new web.Other(FIELD);
    await expect(web.run("page_press", { selector: "div.footer", key: "Enter" })).rejects.toThrow(
      "cannot take the keyboard focus",
    );
    await expect(web.run("page_type", { selector: "div.footer", text: "x" })).rejects.toThrow(
      "cannot take the keyboard focus",
    );
    // Keys that only move around may go elsewhere.
    await web.run("page_press", { selector: "ul.results", key: "ArrowDown" });
    expect(web.keyboard.press).toHaveBeenCalledOnce();

    // Without a target, the focused element is the one checked.
    await web.run("page_press", { key: "Enter" });
    expect(asked(web)).toEqual(["Allow Relay to press Enter in “Name” on shop.example.com?"]);

    // Inside a frame, such as a card form, Relay cannot see what has the focus.
    web.target.focused = new web.Other({ ...PLAIN, frame: true });
    await expect(web.run("page_press", { key: "4" })).rejects.toThrow("embedded frame");
    await expect(web.run("page_press", { key: "Enter" })).rejects.toThrow("embedded frame");
    await web.run("page_press", { key: "Tab" });
    expect(web.keyboard.press).toHaveBeenCalledTimes(3);
  });

  test("every way of pressing Enter or Space is caught", async () => {
    const web = harness("https://shop.example.com/cart");
    // Puppeteer types "\r" and "\n" as Enter.
    await web.run("page_press", { ref: "e2", key: "\n" });
    await web.run("page_press", { ref: "e2", key: "NumpadEnter" });
    // Shift+Enter still submits a single-line field.
    await web.run("page_press", { ref: "e2", key: "Shift+Enter" });
    expect(web.ask).toHaveBeenCalledTimes(3);

    web.target.info = ORDER;
    await web.run("page_press", { ref: "e4", key: "Shift+ " });
    await web.run("page_press", { ref: "e4", key: "Space" });
    await web.run("page_press", { ref: "e4", key: "Shift+Enter" });
    expect(web.ask).toHaveBeenCalledTimes(6);

    // Typing presses keys too, so only text fields take it.
    await expect(web.run("page_type", { ref: "e4", text: "\n" })).rejects.toThrow(
      "not a text field",
    );
    await expect(web.run("page_type", { ref: "e4", text: " " })).rejects.toThrow(
      "not a text field",
    );
    expect(web.handle.type).not.toHaveBeenCalled();
  });

  test("passwords, card details and one-time codes are never typed, even on allowed sites", async () => {
    const web = harness("https://bank.example.com/login");
    await web.sites.setDefault("allow");
    for (const secret of ["password", "payment", "code"] as const) {
      web.target.info = { ...PLAIN, editable: true, secret };
      await expect(web.run("page_fill", { ref: "e2", text: "hunter2" })).rejects.toThrow(
        "Ask the user to fill it in themselves",
      );
      await expect(web.run("page_type", { ref: "e2", text: "hunter2" })).rejects.toThrow(
        "Ask the user to fill it in themselves",
      );
    }
    expect(web.fill).not.toHaveBeenCalled();
    expect(web.handle.type).not.toHaveBeenCalled();
    // Nor chosen, as a card's expiry month is.
    web.target.info = { ...PLAIN, secret: "payment" };
    await expect(web.run("page_select", { ref: "e3", values: ["04"] })).rejects.toThrow(
      "Ask the user to fill it in themselves",
    );
    expect(web.handle.select).not.toHaveBeenCalled();

    // Nor key by key, though moving on from the field is fine.
    web.target.info = { ...FIELD, secret: "password" };
    await expect(web.run("page_press", { ref: "e2", key: "h" })).rejects.toThrow(
      "Ask the user to fill it in themselves",
    );
    await expect(web.run("page_press", { ref: "e2", key: "ControlOrMeta+V" })).rejects.toThrow(
      "Ask the user to fill it in themselves",
    );
    await web.run("page_press", { ref: "e2", key: "Tab" });
    expect(web.keyboard.press).toHaveBeenCalledOnce();
  });

  test("Enter in a field may submit it, except in a search field or with Shift", async () => {
    vi.stubGlobal("navigator", { platform: "Linux x86_64" });
    const web = harness("https://chat.example.com/");
    web.target.info = { ...PLAIN, label: "Message", editable: true, multiline: true };
    await web.run("page_press", { ref: "e3", key: "Enter" });
    expect(asked(web)).toEqual(["Allow Relay to press Enter in “Message” on chat.example.com?"]);
    // The focused element, when the press has no target.
    await web.run("page_press", { key: "Enter" });
    expect(web.ask).toHaveBeenCalledTimes(2);

    await web.run("page_press", { ref: "e3", key: "Shift+Enter" });
    await web.run("page_press", { ref: "e3", key: "Tab" });
    web.target.info = { ...PLAIN, label: "Search", editable: true, search: true };
    await web.run("page_press", { ref: "e3", key: "Enter" });
    expect(web.ask).toHaveBeenCalledTimes(2);

    // Typing a line break into a chat box presses Enter too.
    web.target.info = { ...PLAIN, label: "Message", editable: true, multiline: true };
    web.target.element = { isConnected: true };
    await web.run("page_type", { ref: "e3", text: "Hi\nBye" });
    expect(web.ask).toHaveBeenCalledTimes(3);
    await web.run("page_type", { ref: "e3", text: "Hi" });
    expect(web.ask).toHaveBeenCalledTimes(3);
  });

  test("uploads and the agent's own page JavaScript need approval", async () => {
    const resume = new File(["%PDF"], "resume.pdf", { type: "application/pdf" });
    const web = harness("https://jobs.example.com/apply", undefined, attached(resume));
    const inPage = web.handle.evaluate.getMockImplementation()!;
    web.handle.evaluate.mockImplementation(async (fn, ...args) =>
      fn === uploadInPage ? undefined : inPage(fn, ...args),
    );
    await web.run("page_upload", { ref: "e9", name: "resume.pdf" });
    await web.run("page_evaluate", { expression: "document.title" });
    expect(asked(web)).toEqual([
      "Allow Relay to upload “resume.pdf” on jobs.example.com?",
      "Allow Relay to run its own JavaScript, which can read and change anything, on jobs.example.com?",
    ]);

    web.ask.mockResolvedValueOnce(["Don't allow"]);
    await expect(web.run("page_evaluate", { expression: "document.title" })).rejects.toThrow(
      "did not allow",
    );
    expect(web.page.evaluate).toHaveBeenCalledOnce();
  });

  test("a blocked site's tabs show nothing about it, and cannot be switched to or closed", async () => {
    const web = harness("https://mail.example.com/inbox");
    await web.sites.set("example.com", "block");
    const blocked = {
      id: 1,
      title: "Inbox (3) - me@example.com",
      url: "https://mail.example.com/",
    };
    vi.mocked(chrome.tabs.query).mockResolvedValue([blocked] as never);
    expect(await web.run("tabs_list", {})).toEqual([
      expect.objectContaining({ id: 1, title: "", url: "(blocked by the user)" }),
    ]);
    expect(await web.run("tabs_current", {})).toMatchObject({ title: "" });
    await expect(web.run("tabs_activate", { tabId: 1 })).rejects.toThrow("blocked");
    await expect(web.run("tabs_close", { tabId: 1 })).rejects.toThrow("blocked");
  });

  test("a redirect to a blocked site is refused, and a trailing dot does not escape the block", async () => {
    const web = harness("https://news.test/");
    await web.sites.set("bank.example", "block");
    await expect(web.run("page_goto", { url: "https://bank.example./" })).rejects.toThrow(
      "blocked Relay on bank.example",
    );

    web.known.addFrom("open short.example");
    web.page.goto.mockImplementation(async () => {
      web.page.url = () => "https://bank.example/accounts";
      return null;
    });
    await expect(web.run("page_goto", { url: "https://short.example/x" })).rejects.toThrow(
      "blocked Relay on bank.example",
    );
    expect(web.page.title).not.toHaveBeenCalled();
  });

  test("going to another site needs approval, unless the user named it", async () => {
    const web = harness("https://news.example.com/");
    await web.run("page_goto", { url: "https://news.example.com/world" });
    expect(web.ask).not.toHaveBeenCalled();

    await web.run("page_goto", { url: "https://evil.test/?q=secret" });
    expect(asked(web)).toEqual(["Allow Relay to open https://evil.test/?q=secret?"]);
    web.ask.mockResolvedValueOnce(["Don't allow"]);
    await expect(web.run("tabs_open", { url: "https://other.test/" })).rejects.toThrow(
      "did not allow",
    );
    expect(chrome.tabs.create).not.toHaveBeenCalled();

    web.known.addFrom("Compare prices on https://www.shop.test/deals and other.example");
    await web.run("tabs_open", { url: "https://www.shop.test/deals" });
    await web.run("page_goto", { url: "https://other.example/" });
    await web.run("page_goto", { url: "https://shop.test/" });
    expect(web.ask).toHaveBeenCalledTimes(2);

    // Writing to someone at a site is not asking to read it.
    web.known.addFrom("Reply to jane@mail.test");
    await web.run("page_goto", { url: "https://mail.test/" });
    expect(web.ask).toHaveBeenCalledTimes(3);
  });
});

describe("the user's other tabs", () => {
  const NEWS = "https://example.com/";
  // On a subdomain of the site the user is on, which says nothing about it.
  const MAIL = "https://mail.example.com/inbox/123";
  const SUBJECT = "Re: salary - me@example.com";
  const READ_MAIL = "Allow Relay to read and control your tabs on mail.example.com?";
  const asked = (web: Pick<ReturnType<typeof harness>, "ask">) =>
    web.ask.mock.calls.map(([question]) => question.question);

  /** The user is on the news, and has their mail open in tab 7, on a site they did not name. */
  function withMailTab() {
    const web = harness(NEWS);
    const tabs: Record<number, Partial<chrome.tabs.Tab>> = {
      1: { id: 1, url: NEWS, title: "News" },
      7: { id: 7, url: MAIL, title: SUBJECT },
    };
    vi.mocked(chrome.tabs.get).mockImplementation(
      async (id: number) => (tabs[id] ?? { id, url: NEWS }) as never,
    );
    vi.mocked(chrome.tabs.query).mockResolvedValue(Object.values(tabs) as never);
    return { ...web, tabs };
  }

  test("are read only once the user allows their site, and are listed by site until then", async () => {
    const web = withMailTab();
    expect(await web.run("tabs_list", {})).toEqual([
      expect.objectContaining({ id: 1, title: "News", url: NEWS }),
      expect.objectContaining({ id: 7, title: "", url: "https://mail.example.com/" }),
    ]);

    web.ask.mockResolvedValueOnce(["Don't allow"]);
    await expect(web.run("page_snapshot", { tabId: 7 })).rejects.toThrow("did not allow");
    expect(web.attach).not.toHaveBeenCalled();

    // Allowed once, the site stays readable for the rest of the run.
    web.page.url = () => MAIL;
    await web.run("page_snapshot", { tabId: 7 });
    await web.run("page_screenshot", { tabId: 7 });
    expect(asked(web)).toEqual([READ_MAIL, READ_MAIL]);
    expect(await web.run("tabs_list", {})).toContainEqual(
      expect.objectContaining({ id: 7, title: SUBJECT, url: MAIL }),
    );

    // A tab Relay cannot control is not named either.
    web.tabs[8] = { id: 8, url: "file:///home/me/salary.pdf", title: "salary.pdf" };
    const error = (await web.run("page_snapshot", { tabId: 8 }).catch((e: unknown) => e)) as Error;
    expect(error.message).toMatch("A file: page cannot be controlled");
    expect(error.message).not.toContain("salary");

    // A tab that went to another site since it was attached is asked about too.
    const navigated = harness(NEWS, MAIL);
    await navigated.run("page_snapshot", {});
    expect(asked(navigated)).toEqual([READ_MAIL]);
  });

  test("are not read when the tab goes to one while Relay waits", async () => {
    const BANK = "https://bank.example.org/";
    // While the user decides whether Relay may read the mail.
    const deciding = harness(NEWS, MAIL);
    deciding.ask.mockImplementationOnce(async () => {
      deciding.page.url = () => BANK;
      return ["Allow"];
    });
    await expect(deciding.run("page_snapshot", {})).rejects.toThrow("went to another page");
    expect(deciding.page.evaluate).not.toHaveBeenCalled();
    // Before Relay attached to it, too.
    const unattached = withMailTab();
    unattached.ask.mockImplementationOnce(async () => {
      unattached.tabs[7] = { id: 7, url: BANK };
      return ["Allow"];
    });
    await expect(unattached.run("page_snapshot", { tabId: 7 })).rejects.toThrow(
      "went to another page",
    );
    expect(unattached.attach).not.toHaveBeenCalled();
    // Or one it is already on its way to.
    const leaving = withMailTab();
    leaving.tabs[1] = { id: 1, url: NEWS, pendingUrl: MAIL };
    leaving.ask.mockResolvedValueOnce(["Don't allow"]);
    await expect(leaving.run("page_snapshot", { tabId: 1 })).rejects.toThrow("did not allow");
    expect(asked(leaving)).toEqual([READ_MAIL]);
    expect(leaving.attach).not.toHaveBeenCalled();
    // Or whether to go to another site: the user's new page there stays open.
    const going = harness(NEWS);
    going.ask.mockImplementationOnce(async () => {
      going.page.url = () => `${NEWS}compose`;
      return ["Allow"];
    });
    await expect(going.run("page_goto", { url: "https://other.test/" })).rejects.toThrow(
      "went to another page",
    );
    expect(going.page.goto).not.toHaveBeenCalled();

    // While a tool waits for an element.
    const web = harness(NEWS);
    web.page.waitForSelector.mockImplementation(async () => {
      web.page.url = () => MAIL;
      return web.handle;
    });
    await expect(web.run("page_screenshot", { selector: "#mail" })).rejects.toThrow(
      "went to another page",
    );
    web.page.url = () => NEWS;
    web.target.info = PLAIN;
    await expect(web.run("page_click", { selector: "#mail" })).rejects.toThrow(
      "went to another page",
    );
    expect(web.mouse.click).not.toHaveBeenCalled();
    // Whether the element showed up says something about the page too.
    web.page.url = () => NEWS;
    await expect(web.run("page_wait_for", { selector: "#mail" })).rejects.toThrow(
      "went to another page",
    );
    // So does its not showing up.
    web.page.waitForSelector.mockImplementation(async () => {
      web.page.url = () => MAIL;
      throw new Error("Waiting for selector `#mail` failed");
    });
    for (const tool of ["page_wait_for", "page_hover"]) {
      web.page.url = () => NEWS;
      await expect(web.run(tool, { selector: "#mail" })).rejects.toThrow("went to another page");
    }
    // And how long it took: the wait ends as soon as the tab leaves.
    web.page.url = () => NEWS;
    web.page.waitForSelector.mockImplementation(
      (_selector, { signal }) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason));
          web.navigate(MAIL);
        }),
    );
    await expect(web.run("page_wait_for", { selector: "#mail" })).rejects.toThrow(
      "went to another page",
    );
    expect(web.ask).not.toHaveBeenCalled();

    // Allowing every site does not let a tool go on in a page it cannot control.
    const anywhere = harness(NEWS);
    await anywhere.sites.setDefault("allow");
    anywhere.page.waitForSelector.mockImplementation(async () => {
      anywhere.page.url = () => RELAY_PAGE;
      return anywhere.handle;
    });
    await expect(anywhere.run("page_screenshot", { selector: "#x" })).rejects.toThrow(
      "cannot be controlled",
    );
  });

  test("on no site, such as local files, are listed without their names, even when one is theirs", async () => {
    const web = withMailTab();
    web.tabs[1] = { id: 1, url: "file:///home/me/notes.txt", title: "notes.txt" };
    web.tabs[8] = { id: 8, url: "file:///home/me/salary.pdf", title: "salary.pdf" };
    vi.mocked(chrome.tabs.query).mockResolvedValue([web.tabs[1]] as never);
    await activeTabContext(web);
    await web.sites.setDefault("allow");
    vi.mocked(chrome.tabs.query).mockResolvedValue(Object.values(web.tabs) as never);
    expect(await web.run("tabs_list", {})).toContainEqual(
      expect.objectContaining({ id: 8, title: "", url: "file:///" }),
    );
  });

  test("are brought to the front only once the user allows their site, which then counts as theirs", async () => {
    const web = withMailTab();
    web.ask.mockResolvedValueOnce(["Don't allow"]);
    await expect(web.run("tabs_activate", { tabId: 7 })).rejects.toThrow("did not allow");
    expect(chrome.tabs.update).not.toHaveBeenCalled();
    await web.run("tabs_activate", { tabId: 7 });
    expect(chrome.tabs.update).toHaveBeenCalledWith(7, { active: true });
    expect(asked(web)).toEqual([READ_MAIL, READ_MAIL]);

    // The tab the user is on when they write is theirs to read.
    const own = withMailTab();
    vi.mocked(chrome.tabs.query).mockResolvedValue([own.tabs[7]] as never);
    expect(await activeTabContext(own)).toBe(`Active tab: "${SUBJECT}" at ${MAIL}`);
    await own.run("page_snapshot", { tabId: 7 });
    expect(own.ask).not.toHaveBeenCalled();

    // Unless Relay opened it: a redirect may have left it on a site the user did not pick.
    const redirected = withMailTab();
    vi.mocked(chrome.tabs.query).mockResolvedValue([redirected.tabs[7]] as never);
    (await redirected.opened.reserve()).opened(7);
    expect(await activeTabContext(redirected)).toBe('Active tab: "" at https://mail.example.com/');
    await redirected.run("page_snapshot", { tabId: 7 });
    expect(asked(redirected)).toEqual([READ_MAIL]);

    // While it is still where the user let Relay take it, it is theirs in their next message.
    const followUp = withMailTab();
    const { id } = (await followUp.run("tabs_open", { url: `${NEWS}world` })) as { id: number };
    followUp.known.clear(); // What the browser plugin does when the run ends.
    followUp.tabs[id] = { id, url: `${NEWS}world`, title: "World" };
    vi.mocked(chrome.tabs.query).mockResolvedValue([followUp.tabs[id]] as never);
    expect(await activeTabContext(followUp)).toBe(`Active tab: "World" at ${NEWS}world`);
    expect(followUp.ask).not.toHaveBeenCalled();
    // Or where it went with the user's leave after that.
    await followUp.run("page_goto", { url: "https://other.test/", tabId: id });
    followUp.known.clear();
    followUp.tabs[id] = { id, url: "https://other.test/", title: "Other" };
    vi.mocked(chrome.tabs.query).mockResolvedValue([followUp.tabs[id]] as never);
    expect(await activeTabContext(followUp)).toBe('Active tab: "Other" at https://other.test/');
    // Or a site the user let Relay read there, after a click took it there.
    followUp.tabs[id] = { id, url: "https://third.test/", title: "Third" };
    followUp.page.url = () => "https://third.test/";
    await followUp.run("page_snapshot", { tabId: id });
    followUp.known.clear();
    vi.mocked(chrome.tabs.query).mockResolvedValue([followUp.tabs[id]] as never);
    expect(await activeTabContext(followUp)).toBe('Active tab: "Third" at https://third.test/');
  });

  test("a redirect lands on shows only its site, until the user lets Relay read it", async () => {
    const web = withMailTab();
    web.known.addFrom("open short.example");
    web.page.goto.mockImplementation(async () => {
      web.page.url = () => MAIL;
      return null;
    });
    web.page.title.mockResolvedValue(SUBJECT);
    expect(await web.run("page_goto", { url: "https://short.example/x" })).toEqual({
      url: "https://mail.example.com/",
      title: "",
    });
    // Or one that comes while Relay reads the title.
    web.page.url = () => NEWS;
    web.page.goto.mockResolvedValue(null);
    web.page.title.mockImplementation(async () => {
      web.page.url = () => MAIL;
      return SUBJECT;
    });
    expect(await web.run("page_goto", { url: "https://short.example/x" })).toEqual({
      url: "https://mail.example.com/",
      title: "",
    });
    // Or from it, to a site Relay may read.
    web.page.url = () => NEWS;
    web.page.goto.mockImplementation(async () => {
      web.page.url = () => MAIL;
      return null;
    });
    web.page.title.mockImplementation(async () => {
      web.page.url = () => NEWS;
      return SUBJECT;
    });
    expect(await web.run("page_goto", { url: "https://short.example/x" })).toEqual({
      url: NEWS,
      title: "",
    });
    // The harness gives the new tab id 2.
    web.tabs[2] = { id: 2, url: MAIL, title: SUBJECT };
    expect(await web.run("tabs_open", { url: "https://short.example/y" })).toMatchObject({
      id: 2,
      url: "https://mail.example.com/",
      title: "",
    });
    expect(web.ask).not.toHaveBeenCalled();
  });

  test("are closed only once the user allows it, unlike tabs Relay opened", async () => {
    const web = withMailTab();
    web.ask.mockResolvedValueOnce(["Don't allow"]);
    await expect(web.run("tabs_close", { tabId: 7 })).rejects.toThrow("did not allow");
    expect(chrome.tabs.remove).not.toHaveBeenCalled();
    await web.run("tabs_close", { tabId: 7 });
    expect(chrome.tabs.remove).toHaveBeenCalledWith(7);
    expect(asked(web)).toEqual([
      `Allow Relay to close your tab “${SUBJECT}” on mail.example.com?`,
      `Allow Relay to close your tab “${SUBJECT}” on mail.example.com?`,
    ]);
    // Without "Always allow", which would let Relay do anything there.
    expect(web.ask.mock.calls[0]![0].options.map((option) => option.label)).toEqual([
      "Allow",
      "Don't allow",
    ]);

    // A tab that is on no site, such as a new tab page, is asked about without one.
    web.tabs[9] = { id: 9, url: "chrome://newtab/", title: "New Tab" };
    await web.run("tabs_close", { tabId: 9 });
    expect(asked(web).at(-1)).toBe("Allow Relay to close your tab “New Tab”?");

    // Not if the tab went elsewhere while the user decided.
    web.ask.mockImplementationOnce(async () => {
      web.tabs[7] = { id: 7, url: "https://mail.example.com/compose", title: "Draft" };
      return ["Allow"];
    });
    await expect(web.run("tabs_close", { tabId: 7 })).rejects.toThrow("went to another page");
    web.ask.mockImplementationOnce(async () => {
      web.tabs[7] = { ...web.tabs[7], pendingUrl: "https://bank.example.org/" };
      return ["Allow"];
    });
    await expect(web.run("tabs_close", { tabId: 7 })).rejects.toThrow("went to another page");
    expect(chrome.tabs.remove).toHaveBeenCalledTimes(2);

    const { id } = (await web.run("tabs_open", { url: `${NEWS}world` })) as { id: number };
    await web.run("tabs_close", { tabId: id });
    // Nor are tabs on a site the user allows.
    await web.sites.set("mail.example.com", "allow");
    web.tabs[7] = { id: 7, url: MAIL, title: SUBJECT };
    await web.run("tabs_close", { tabId: 7 });
    expect(web.ask).toHaveBeenCalledTimes(5);
  });
});

describe("describeInPage", () => {
  /** Just enough of a DOM element for describeInPage. */
  function element(
    tagName: string,
    attributes: Record<string, string> = {},
    {
      text = "",
      form = null as object | null,
      editable = false,
      control = null as object | null,
    } = {},
  ) {
    const el = {
      tagName: tagName.toUpperCase(),
      id: attributes.id ?? "",
      innerText: text,
      value: attributes.value ?? "",
      isContentEditable: editable,
      getAttribute: (name: string) => attributes[name] ?? null,
      closest: (selector: string) =>
        selector === "form" ? form : selector === "label" ? null : (control ?? el),
    };
    return el as unknown as Element;
  }
  const form = (attributes: Record<string, string> = {}, hasSearch = false) => ({
    getAttribute: (name: string) => attributes[name] ?? null,
    querySelector: () => (hasSearch ? {} : null),
  });

  test("a form's submit button submits, unless the form only searches", () => {
    const login = form({ method: "post" });
    expect(describeInPage(element("button", {}, { text: "Continue", form: login }))).toMatchObject({
      label: "Continue",
      submits: true,
    });
    // A form without a method may still send, from the page's own JavaScript.
    expect(describeInPage(element("button", {}, { text: "Next", form: form() })).submits).toBe(
      true,
    );
    expect(
      describeInPage(element("button", {}, { text: "Go", form: form({ role: "search" }) })).submits,
    ).toBe(false);
    expect(
      describeInPage(element("button", { type: "button" }, { text: "Show more", form: login }))
        .submits,
    ).toBe(false);
  });

  test("a submit button outside its form, or in a whole-page form with a search box, submits", () => {
    const button = element("button", { form: "checkout" }, { text: "Continue" });
    Object.assign(button, { form: form({ method: "post" }) });
    expect(describeInPage(button).submits).toBe(true);
    // ASP.NET pages are one big form, header search box and all.
    const page = form({ method: "post" }, true);
    expect(describeInPage(element("button", {}, { text: "Apply", form: page })).submits).toBe(true);
    expect(describeInPage(element("input", { name: "email" }, { form: page })).search).toBe(false);
    expect(describeInPage(element("button", {}, { text: "Search", form: page })).submits).toBe(
      false,
    );
  });

  test("a label stands for its control", () => {
    const control = element("button", {}, { text: "Go", form: form({ method: "post" }) });
    const label = Object.assign(element("label", {}, { text: "Go" }), { control });
    const span = element("span", {}, { text: "Go" });
    Object.assign(span, { closest: (selector: string) => (selector === "label" ? label : span) });
    expect(describeInPage(span).submits).toBe(true);
  });

  test("a keyword beyond the first 60 characters of a label still counts", () => {
    const text = "Review the items in your basket and your delivery address, then place order";
    expect(describeInPage(element("div", { role: "button" }, { text })).submits).toBe(true);
  });

  test("buttons and links that send, buy or delete submit wherever they are", () => {
    for (const text of ["Send", "Place order", "Delete account", "Pay now", "Post"]) {
      expect(describeInPage(element("div", { role: "button" }, { text })).submits).toBe(true);
    }
    for (const text of ["Posts", "Settings", "Show details"]) {
      expect(describeInPage(element("a", { href: "/x" }, { text })).submits).toBe(false);
    }
    // The control a click inside lands on, such as a button around an icon.
    const button = element("button", { "aria-label": "Send message", type: "button" });
    expect(describeInPage(element("svg", {}, { control: button }))).toMatchObject({
      label: "Send message",
      submits: true,
    });
  });

  test("fields are editable, search fields say so, and secrets are recognized", () => {
    expect(describeInPage(element("input", { name: "q", type: "search" }))).toMatchObject({
      editable: true,
      search: true,
    });
    expect(describeInPage(element("textarea", { placeholder: "Message" }))).toMatchObject({
      label: "Message",
      editable: true,
      multiline: true,
      search: false,
    });
    expect(describeInPage(element("div", {}, { editable: true })).multiline).toBe(true);
    expect(describeInPage(element("input", { type: "checkbox" })).editable).toBe(false);

    expect(describeInPage(element("input", { type: "password" })).secret).toBe("password");
    expect(describeInPage(element("input", { autocomplete: "cc-number" })).secret).toBe("payment");
    expect(describeInPage(element("input", { name: "cvv" })).secret).toBe("payment");
    expect(describeInPage(element("input", { autocomplete: "one-time-code" })).secret).toBe("code");
    expect(describeInPage(element("input", { name: "one_time_code" })).secret).toBe("code");
    expect(describeInPage(element("input", { name: "otp" })).secret).toBe("code");
    // A password shown as text by a "show password" button.
    expect(
      describeInPage(element("input", { type: "text", autocomplete: "current-password" })).secret,
    ).toBe("password");
    expect(describeInPage(element("input", { name: "email" })).secret).toBeUndefined();
  });
});

describe("open tab limit", () => {
  test("limits Relay to 5 open tabs by default before asking for approval", async () => {
    const web = harness("https://example.com/");
    for (let i = 0; i < 5; i++) {
      await web.run("tabs_open", { url: `https://example.com/${i}` });
    }
    expect(chrome.tabs.create).toHaveBeenCalledTimes(5);

    await expect(web.run("tabs_open", { url: "https://other.test/" })).rejects.toThrow(
      "Relay can only have 5 tabs open at a time (open tabIds: 2, 3, 4, 5, 6)",
    );
    expect(web.ask).not.toHaveBeenCalled();
    expect(chrome.tabs.create).toHaveBeenCalledTimes(5);
  });

  test("closing a tab with tabs_close or externally frees its slot", async () => {
    const web = harness("https://example.com/");
    await setMaxOpenTabs(web.storage, 2);
    await web.run("tabs_open", { url: "https://example.com/1" });
    await web.run("tabs_open", { url: "https://example.com/2" });

    await web.run("tabs_close", { tabId: 2 });
    await web.run("tabs_open", { url: "https://example.com/3" });
    expect(chrome.tabs.create).toHaveBeenCalledTimes(3);

    web.removeTab(3);
    await web.run("tabs_open", { url: "https://example.com/4" });
    expect(chrome.tabs.create).toHaveBeenCalledTimes(4);
  });

  test("respects a user-configured limit and picks up changes immediately", async () => {
    const web = harness("https://example.com/");
    await setMaxOpenTabs(web.storage, 2);
    await web.run("tabs_open", { url: "https://example.com/a" });
    await web.run("tabs_open", { url: "https://example.com/b" });
    await expect(web.run("tabs_open", { url: "https://example.com/c" })).rejects.toThrow(
      "Relay can only have 2 tabs open at a time",
    );

    await setMaxOpenTabs(web.storage, 3);
    await web.run("tabs_open", { url: "https://example.com/c" });
    expect(chrome.tabs.create).toHaveBeenCalledTimes(3);
  });

  test("concurrent tabs_open calls cannot exceed the limit", async () => {
    const web = harness("https://example.com/");
    await setMaxOpenTabs(web.storage, 2);

    const results = await Promise.allSettled([
      web.run("tabs_open", { url: "https://example.com/1" }),
      web.run("tabs_open", { url: "https://example.com/2" }),
      web.run("tabs_open", { url: "https://example.com/3" }),
      web.run("tabs_open", { url: "https://example.com/4" }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(2);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(2);
    expect(chrome.tabs.create).toHaveBeenCalledTimes(2);
  });

  test("a failed tabs_open releases its slot and closes any tab it created", async () => {
    const web = harness("https://example.com/");
    await setMaxOpenTabs(web.storage, 1);

    // Denied before tab creation: slot released, nothing removed.
    web.ask.mockResolvedValueOnce(["Don't allow"]);
    await expect(web.run("tabs_open", { url: "https://other.test/" })).rejects.toThrow(
      "did not allow",
    );
    expect(chrome.tabs.remove).not.toHaveBeenCalled();

    // Redirect to a blocked site after tab creation: closes the created tab and frees the slot.
    await web.sites.set("bank.example", "block");
    web.page.goto.mockImplementationOnce(async () => {
      web.page.url = () => "https://bank.example/login";
      return null;
    });
    await expect(web.run("tabs_open", { url: "https://example.com/redirect" })).rejects.toThrow(
      "blocked Relay on bank.example",
    );
    expect(chrome.tabs.remove).toHaveBeenCalledWith(2);

    // Failure during navigation after tab creation: closes the created tab and frees the slot.
    web.page.url = () => "https://example.com/";
    web.page.goto.mockRejectedValueOnce(new Error("net::ERR_FAILED"));
    await expect(web.run("tabs_open", { url: "https://example.com/broken" })).rejects.toThrow(
      "net::ERR_FAILED",
    );
    expect(chrome.tabs.remove).toHaveBeenCalledWith(3);

    // With all failed attempts cleaned up, the single slot is still available.
    await web.run("tabs_open", { url: "https://example.com/ok" });
    expect(chrome.tabs.create).toHaveBeenCalledTimes(3);
  });
});
