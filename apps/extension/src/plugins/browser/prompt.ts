import { CodeMode } from "@opencode/codemode";

import type { ScriptApi } from "../../core/plugin.ts";

export const SCRIPTING_PROMPT = `## Browser scripting

You control the browser with the \`execute\` tool. It runs a script in a restricted JavaScript language: plain and async functions, destructuring, control flow, \`await\`, and built-ins such as Array, Object, JSON, Math, Date, RegExp, Map, Set and URL. There are no classes, timers, DOM, \`fetch\` or modules. The script reaches the browser only through the \`tools.*\` functions listed below, plus \`sleep(ms)\` and \`console.log(...)\`.

Each tool takes at most one object argument and returns JSON. The final expression is the script's result, or use \`return\`. The result and console output together are cut off at 30,000 bytes, so extract what you need rather than returning whole pages.

Work in a loop of inspect, act, verify:

1. Inspect before acting: \`await tools.page.snapshot()\`. Do not guess selectors.
2. Act through refs or stable selectors. Keep dependent steps in one script, because transient UI such as an open menu does not survive between scripts:
   \`await tools.page.click({ ref: "e7", navigation: true }); await tools.page.snapshot()\`
3. Verify the outcome from the page itself (its URL, its visible text). A script that did not throw is not proof that the action worked.

Notes:

- To read or extract content, prefer \`tools.page.evaluate({ expression })\` with one expression that returns structured JSON, for example \`"document.querySelector('article').innerText"\`. The expression is regular browser JavaScript running in the page, unlike the script itself.
- Use \`tools.page.screenshot()\` when layout or visuals matter; you receive the image with the result.
- Scripts time out after 60 seconds unless you pass \`timeoutMs\`.
- Browser-internal pages (chrome://, the extension store) cannot be controlled. Open a regular page with \`tools.tabs.open({ url })\`.
- When a page needs the user (login, CAPTCHA, two-factor code, payment confirmation), stop and ask them to do it in the tab, then continue.`;

/** Documents every script tool with the signatures CodeMode generates from its schemas. */
export function scriptToolsPrompt(apis: readonly ScriptApi[]): string {
  const { catalog } = CodeMode.make({
    tools: Object.fromEntries(apis.map((api) => [api.name, api.tools])),
  });
  const sections = apis.map((api) => {
    const signatures = catalog
      .filter((tool) => tool.path.startsWith(`${api.name}.`))
      .map((tool) => `/** ${tool.description} */\n${tool.signature}`);
    return `### tools.${api.name}\n\n${api.description}\n\n\`\`\`ts\n${signatures.join("\n\n")}\n\`\`\``;
  });
  return `## Script tools\n\n${sections.join("\n\n")}`;
}
