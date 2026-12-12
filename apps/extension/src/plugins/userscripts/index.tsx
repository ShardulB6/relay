import { arr, bool, obj, str } from "@earendil-works/pi-schema";

import { confirmAction, definePlugin, scriptTool, type ToolOptions } from "../../core/plugin.ts";
import { userscripts } from "./client.ts";
import { siteMatch } from "./manager.ts";
import type { SaveUserScript } from "./protocol.ts";
import { USERSCRIPTS_PROMPT } from "./prompt.ts";
import {
  SaveUserScriptSchema,
  UserScriptDetailsSchema,
  UserScriptsStatusSchema,
  UserScriptSummarySchema,
} from "./schemas.ts";
import { UserScriptsSettings } from "./settings.tsx";

const Id = obj({ id: str() });

/**
 * Have the user approve a script the agent saves or turns on: it runs on every matching page
 * load, even with Relay closed, so a page that talked the agent into writing one could keep
 * reading that site. Each change is approved on its own, with the code and sites it runs on.
 */
function approveScript(
  ask: ToolOptions["ask"],
  verb: string,
  script: { name: string; matches: readonly string[]; code: string; enabled: boolean },
): Promise<void> {
  // On one short line, so a long name cannot push the sites out of view.
  const line = script.name.replace(/\s+/g, " ").trim();
  const name = line.length > 80 ? `${line.slice(0, 79)}…` : line;
  return confirmAction(ask, {
    header: "Userscript",
    question: `Allow Relay to ${verb} the userscript “${name}”?`,
    detail: `Runs on ${script.matches.join(", ")} on every page load, even when Relay is closed${script.enabled ? "" : ", once turned on"}.\n\n${script.code}`,
  });
}

/**
 * Save `input` once the user approves it. A new script without match patterns gets the active
 * tab's site here, so the user approves the patterns it is saved with.
 */
async function saveScript(ask: ToolOptions["ask"], input: SaveUserScript) {
  const previous = input.id === undefined ? undefined : await userscripts.get(input.id);
  let matches = input.matches ?? previous?.matches;
  if (matches === undefined) {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    matches = [siteMatch(tab?.url ?? "")];
  }
  const enabled = input.enabled ?? previous?.enabled ?? true;
  await approveScript(ask, previous ? "change" : "save", { ...input, matches, enabled });
  return userscripts.save({ ...input, matches, enabled });
}

export default definePlugin({
  id: "userscripts",
  name: "Userscripts",
  description: "Lets the agent save scripts that customize the sites you visit.",
  setup(relay) {
    // Called from scripts, next to the browser tools that inspect the page.
    const tools = [
      scriptTool({
        name: "userscripts_list",
        description: "Every saved userscript, without its code.",
        parameters: obj({}),
        returns: arr(UserScriptSummarySchema),
        execute: () => userscripts.list(),
      }),
      scriptTool({
        name: "userscripts_get",
        description: "One userscript, with its code.",
        parameters: Id,
        returns: UserScriptDetailsSchema,
        execute: ({ id }) => userscripts.get(id),
      }),
      scriptTool({
        name: "userscripts_save",
        description: "Create a userscript, or update the one with the given id.",
        parameters: SaveUserScriptSchema,
        returns: UserScriptDetailsSchema,
        execute: (script, { ask }) => saveScript(ask, script),
      }),
      scriptTool({
        name: "userscripts_set_enabled",
        description: "Turn a userscript on or off.",
        parameters: obj({ id: str(), enabled: bool() }),
        returns: UserScriptDetailsSchema,
        execute: async ({ id, enabled }, { ask }) => {
          if (enabled) {
            await approveScript(ask, "turn on", { ...(await userscripts.get(id)), enabled });
          }
          return userscripts.setEnabled(id, enabled);
        },
      }),
      scriptTool({
        name: "userscripts_remove",
        description: "Delete a userscript.",
        parameters: Id,
        returns: obj({ removed: str(), message: str() }),
        execute: ({ id }) => userscripts.remove(id),
      }),
      scriptTool({
        name: "userscripts_status",
        description: "Whether Chrome lets Relay run userscripts.",
        parameters: obj({}),
        returns: UserScriptsStatusSchema,
        execute: () => userscripts.status(),
      }),
    ];
    for (const tool of tools) relay.registerTool(tool);
    relay.registerPromptSection(USERSCRIPTS_PROMPT);
    relay.registerSettingsPage(() => <UserScriptsSettings storage={relay.storage} />);
  },
});
