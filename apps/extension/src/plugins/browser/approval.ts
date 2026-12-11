import { ALLOW, DENY, notAllowedError, type ToolOptions } from "../../core/plugin.ts";
import { siteOf, type SitePolicies } from "./sites.ts";

/** The error a tool fails with on a site the user blocked. */
export function blockedError(site: string): Error {
  return new Error(
    `The user has blocked Relay on ${site}: it cannot read or control that site. Do not try to reach it another way; tell the user.`,
  );
}

/** Fail if the user blocked the site `url` is on. */
export async function assertNotBlocked(sites: SitePolicies, url: string): Promise<void> {
  if ((await sites.policy(url)) === "block") throw blockedError(siteOf(url));
}

/** Whether the user blocked the site `url` is on; never for a URL that is on no site. */
export async function isBlocked(sites: SitePolicies, url: string | undefined): Promise<boolean> {
  if (!url) return false;
  try {
    return (await sites.policy(url)) === "block";
  } catch {
    return false;
  }
}

/**
 * Let `action` go ahead on the site `url` is on, as its policy says: at once on an allowed site,
 * never on a blocked one, and otherwise once the user approves it. Resolves to whether the user
 * was asked, since the page may have changed while they decided.
 */
export async function approve(
  sites: SitePolicies,
  ask: ToolOptions["ask"],
  {
    url,
    header,
    action,
    once = "Just this once.",
  }: {
    url: string;
    header: string;
    action: string;
    /** What allowing it without "Always allow" covers. */
    once?: string;
  },
): Promise<boolean> {
  const site = siteOf(url);
  const policy = await sites.policy(url);
  if (policy === "block") throw blockedError(site);
  if (policy === "allow") return false;
  const always = `Always allow on ${site}`;
  const answer = await ask({
    header,
    question: `Allow Relay to ${action}?`,
    options: [
      { label: ALLOW, description: once },
      {
        label: always,
        description: `Relay will read and act on ${site} and its subdomains without asking, in this and later tasks. Change this in the Browser scripting plugin's settings.`,
      },
      { label: DENY },
    ],
  });
  if (answer.includes(ALLOW)) return true;
  if (answer.includes(always)) {
    await sites.set(site, "allow");
    return true;
  }
  throw notAllowedError(answer);
}

/**
 * Sites the user named in their messages, was on when they sent one, or let Relay read or go to
 * since. Reading them and going to them is what the user asked for, so it needs no approval;
 * acting on them still follows their policy.
 *
 * Each is one host, with or without "www.": naming google.com says nothing about
 * mail.google.com, which holds the user's mail.
 */
export class KnownSites {
  #sites = new Set<string>();

  /** Remember the sites named in `text`, by hostname or URL. */
  addFrom(text: string): void {
    // Not the domain of an email address: writing to someone there is not asking to read it.
    for (const [name] of text.toLowerCase().matchAll(/(?<![@\w.-])(?:[a-z0-9-]+\.)+[a-z]{2,}\b/g)) {
      this.add(name);
    }
  }

  add(site: string): void {
    this.#sites.add(withoutWww(site));
  }

  /** Forget them all, once the agent finishes the messages that named them. */
  clear(): void {
    this.#sites.clear();
  }

  has(site: string): boolean {
    return this.#sites.has(withoutWww(site));
  }
}

function withoutWww(site: string): string {
  return site.replace(/^www\./, "");
}

/** What allowing a site once covers, when that lets Relay read it for the rest of the task. */
const forThisTask = (site: string) =>
  `Relay can read and control your tabs on ${site} until it finishes this task.`;

/**
 * Let a script go to `to`. Going to a site the user named, was on, or let Relay reach needs no
 * approval; any other site follows its policy.
 */
export async function approveNavigation(
  sites: SitePolicies,
  known: KnownSites,
  ask: ToolOptions["ask"],
  to: string,
): Promise<void> {
  const site = siteOf(to);
  if (known.has(site)) return assertNotBlocked(sites, to);
  await approve(sites, ask, {
    url: to,
    header: "New site",
    action: `open ${clip(to, 120)}`,
    once: forThisTask(site),
  });
  // The script goes there to read it.
  known.add(site);
}

/**
 * Let a script read and control a tab on the site `url` is on. Its page can hold anything the
 * user is signed in to, such as their mail, so a site the user did not name or let Relay reach
 * follows its policy, and the user decides once per run.
 */
export async function approveReading(
  sites: SitePolicies,
  known: KnownSites,
  ask: ToolOptions["ask"],
  url: string,
): Promise<void> {
  const site = siteOf(url);
  if (known.has(site)) return assertNotBlocked(sites, url);
  await approve(sites, ask, {
    url,
    header: "Read site",
    action: `read and control your tabs on ${site}`,
    once: forThisTask(site),
  });
  known.add(site);
}

/**
 * Whether scripts may read the site `url` is on without asking: one the user named, was on, or
 * let Relay reach, or one they allow. Never a blocked one.
 */
export async function isReadable(
  sites: SitePolicies,
  known: KnownSites,
  url: string,
): Promise<boolean> {
  // Pages on no site, such as local files, are never read without asking.
  if (!/^https?:/.test(url)) return false;
  const policy = await sites.policy(url);
  return policy !== "block" && (known.has(siteOf(url)) || policy === "allow");
}

export function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** What an element is, as far as approvals go. */
export interface ElementInfo {
  /** What the user would call it, such as a button's text. */
  label: string;
  /** Clicking it, or pressing Enter on it, likely submits, sends, buys or deletes something. */
  submits: boolean;
  /** Text can be typed into it. */
  editable: boolean;
  /** It holds line breaks, though Enter there may send what it holds, as in a chat box. */
  multiline: boolean;
  /** A search field, where Enter only searches. */
  search: boolean;
  /** A frame, such as a payment form or a video, whose insides Relay cannot see. */
  frame: boolean;
  /** A field only the user may fill in. */
  secret?: "password" | "payment" | "code";
}

/**
 * Describe the element a script targets, or the control it is part of: a label's control, or
 * the button a click inside lands on.
 *
 * Runs inside the page (serialized by `evaluate`), so it must stay self-contained.
 */
export function describeInPage(target: Element): ElementInfo {
  const start = (target.closest("label") as HTMLLabelElement | null)?.control ?? target;
  const el = (start.closest(
    "button, input, select, textarea, a[href], summary, [role=button], [role=link], [role=menuitem], [role=tab], [role=option], [contenteditable]",
  ) ?? start) as HTMLElement;
  const attr = (name: string) => el.getAttribute(name) ?? "";
  const clean = (text: string | null | undefined) => (text ?? "").replace(/\s+/g, " ").trim();
  const tag = el.tagName.toLowerCase();
  const field = el as HTMLInputElement;
  const type =
    tag === "input"
      ? (attr("type") || "text").toLowerCase()
      : tag === "button"
        ? (attr("type") || "submit").toLowerCase()
        : "";
  const button = tag === "button" || ["submit", "button", "reset", "image"].includes(type);
  const text =
    clean(attr("aria-label")) ||
    clean(el.innerText).slice(0, 200) ||
    (button ? clean(field.value) : "") ||
    clean(attr("placeholder")) ||
    clean(attr("title")) ||
    clean(attr("name")) ||
    tag;
  const label = text.length > 60 ? `${text.slice(0, 59)}…` : text;

  // A control's own form, which it may name from outside it (`form="checkout"`).
  const form = ("form" in el ? (el as HTMLButtonElement).form : null) ?? el.closest("form");
  // Only the control itself, or a form that is all search, makes it a search: a whole page may
  // be one form, with a search box in its header.
  const search =
    type === "search" ||
    ["searchbox", "combobox"].includes(attr("role")) ||
    /search/i.test(`${attr("aria-label")} ${attr("placeholder")} ${attr("name")} ${el.id}`) ||
    (button && /^search$/i.test(text)) ||
    form?.getAttribute("role") === "search" ||
    /search/i.test(form?.getAttribute("action") ?? "");
  // A form without a method may still send what it holds, from the page's own JavaScript.
  const formSends =
    !!form && !search && (form.getAttribute("method") ?? "").toLowerCase() !== "get";
  const submitControl =
    (tag === "button" && type === "submit") ||
    (tag === "input" && (type === "submit" || type === "image"));
  const consequential =
    /\b(send|submit|pay|buy|purchase|place order|checkout|check out|delete|remove|confirm|publish|post|transfer|subscribe|unsubscribe|book|reserve|donate)\b/i;
  const submits = !search && ((submitControl && formSends) || consequential.test(text));
  const frame = ["iframe", "frame", "object", "embed"].includes(tag);

  const editable =
    (tag === "input" &&
      ![
        "button",
        "submit",
        "reset",
        "image",
        "checkbox",
        "radio",
        "file",
        "range",
        "color",
        "hidden",
      ].includes(type)) ||
    tag === "textarea" ||
    el.isContentEditable === true;
  const multiline = tag === "textarea" || el.isContentEditable === true;

  const hints =
    `${attr("autocomplete")} ${attr("name")} ${el.id} ${attr("aria-label")} ${attr("placeholder")}`.toLowerCase();
  const secret =
    type === "password" || /(current|new)-password/.test(hints)
      ? "password"
      : /one.?time.?code|\botp\b|verification.?code|passcode/.test(hints)
        ? "code"
        : /\bcc-|card.?(number|num|no)\b|cardnumber|\bcvc|\bcvv|\bcsc\b|security.?code/.test(hints)
          ? "payment"
          : undefined;
  return { label, submits, editable, multiline, search, frame, ...(secret ? { secret } : {}) };
}

/**
 * The element keys go to: the focused element, inside shadow roots too. An iframe when the
 * focus is inside one.
 *
 * Runs inside the page (serialized by `evaluate`), so it must stay self-contained.
 */
export function focusedInPage(): Element {
  let el: Element = document.activeElement ?? document.body;
  while (el.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
  return el;
}

/**
 * The element a click at (`x`, `y`) lands on, inside shadow roots too.
 *
 * Runs inside the page (serialized by `evaluate`), so it must stay self-contained.
 */
export function hitInPage(x: number, y: number): Element | null {
  let el = document.elementFromPoint(x, y);
  while (el?.shadowRoot) {
    const inner = el.shadowRoot.elementFromPoint(x, y);
    if (!inner || inner === el) break;
    el = inner;
  }
  return el;
}

/**
 * Whether `other` is `el` or inside it, across shadow roots, or with `ancestorsToo`, contains
 * it.
 *
 * Runs inside the page (serialized by `evaluate`), so it must stay self-contained.
 */
export function relatedInPage(el: Node, other: Node, ancestorsToo: boolean): boolean {
  const within = (inner: Node, outer: Node) => {
    for (let node: Node | null = inner; node;) {
      if (node === outer) return true;
      node = node.parentNode ?? (node as ShadowRoot).host ?? null;
    }
    return false;
  };
  return within(other, el) || (ancestorsToo && within(el, other));
}

/** Why Relay does not click or type into a frame. */
export function frameError(): Error {
  return new Error(
    "That is an embedded frame, such as a payment form, a sign-in box or a video. Relay cannot see inside frames, so it does not click, press keys or type in them. Ask the user to do this part themselves.",
  );
}

/** Why the agent never fills in a secret field, and what to do instead. */
export function secretError(secret: NonNullable<ElementInfo["secret"]>): Error {
  const what = {
    password: "passwords",
    payment: "payment card details",
    code: "one-time codes",
  }[secret];
  return new Error(
    `This field takes ${what}, which Relay never enters. Ask the user to fill it in themselves in the tab, then continue.`,
  );
}
