import type { ScriptApi } from "../../core/plugin.ts";

export const SCRIPTING_PROMPT = `## Browser scripting

You control the browser with the \`execute\` tool. It runs JavaScript that you write, with these globals:

- \`page\`: a Puppeteer \`Page\` for the tab the user is looking at. The standard Puppeteer API applies: \`page.goto(url)\`, \`page.url()\`, \`page.title()\`, \`page.evaluate(fn, ...args)\`, \`page.locator(selector)\`, \`page.$(selector)\`, \`page.keyboard\`, \`page.mouse\`, \`page.waitForSelector(selector)\`, \`page.waitForNavigation()\`.
- \`snapshot(options?)\`: a compact text view of the page with headings, text and interactive elements labelled with refs such as \`[e12]\`. Options: \`{ within: "css selector", interactiveOnly: true, maxChars: 12000, page }\`.
- \`ref("e12")\`: the element behind a ref from the latest snapshot, as a Puppeteer \`ElementHandle\` (\`.click()\`, \`.type(text)\`, \`.press(key)\`, \`.hover()\`, \`.select(value)\`, \`.evaluate(fn)\`). Refs go stale after a navigation or a new snapshot.
- \`screenshot(options?)\`: a JPEG of the viewport. Return it to see it. Pass \`{ fullPage: true }\` for the whole page.
- \`tabs\`: \`tabs.list()\`, \`tabs.current()\`, \`tabs.open(url, { active })\` (returns a Page), \`tabs.page(tabId)\` (returns a Page), \`tabs.activate(tabId)\`, \`tabs.close(tabId)\`.
- \`state\`: an object that persists between scripts. Keep data and helper functions on it.
- \`sleep(ms)\` and \`console.log(...)\`, whose output is returned to you.

A single expression returns its value, for example \`await page.title()\`. Longer scripts need an explicit \`return\`. Return values are serialized as JSON and cut off at 30,000 characters, so extract what you need rather than returning whole pages.

Work in a loop of inspect, act, verify:

1. Inspect before acting: \`return await snapshot()\`. Do not guess selectors.
2. Act through refs or stable selectors. Keep dependent steps in one script, because transient UI such as an open menu does not survive between scripts:
   \`await Promise.all([page.waitForNavigation(), (await ref("e7")).click()]); return await snapshot()\`
3. Verify the outcome from the page itself (its URL, its visible text). A script that did not throw is not proof that the action worked.

Notes:

- To read content, prefer \`page.evaluate(() => document.querySelector("article").innerText)\` over a screenshot. Use screenshots when layout or visuals matter.
- To extract data, use one \`page.evaluate\` that returns structured JSON.
- \`.type()\` appends to a field. To replace its value, select the existing text first with \`await el.click({ count: 3 })\`.
- Element handles are not serializable. Return plain data.
- Scripts time out after 60 seconds unless you pass \`timeoutMs\`. A script that times out or is aborted resets the sandbox and clears \`state\`.
- Browser-internal pages (chrome://, the extension store) cannot be controlled. Open a regular page with \`tabs.open(url)\`.
- When a page needs the user (login, CAPTCHA, two-factor code, payment confirmation), stop and ask them to do it in the tab, then continue.`;

/** Documents script APIs contributed by plugins. */
export function pluginApisPrompt(apis: readonly ScriptApi[]): string {
  if (apis.length === 0) return "";
  const entries = apis.map((api) => `- \`${api.name}\`: ${api.description}`);
  return `## Plugin APIs in scripts\n\nThese globals are also available inside \`execute\` scripts. Every method is async.\n\n${entries.join("\n")}`;
}
