import { arr, bool, num, obj, oneOf, opt, str, type Static } from "@earendil-works/pi-schema";

import { RUN_AT } from "./protocol.ts";

// The tools' schemas, kept out of protocol.ts so the service worker does not bundle pi-schema.

export const RunAtSchema = oneOf(RUN_AT, {
  description: "When the script runs on a page load. Default: document_idle.",
});

const ScriptFields = {
  id: str(),
  name: str(),
  description: str(),
  matches: arr(str()),
  runAt: RunAtSchema,
  enabled: bool(),
  createdAt: num(),
  updatedAt: num(),
};

/** A script as stored. */
const UserScriptSchema = obj({ ...ScriptFields, code: str() });

const SummaryFields = {
  ...ScriptFields,
  registered: bool({ description: "Whether Chrome runs it on matching page loads." }),
  siteAccess: bool({
    description:
      "Whether the user let Relay run scripts on its sites, on the userscripts settings page.",
  }),
  error: opt(str()),
};

export const UserScriptSummarySchema = obj(SummaryFields);

export const UserScriptDetailsSchema = obj({ ...SummaryFields, code: str() });

export const SaveUserScriptSchema = obj({
  id: opt(str({ description: "Omit to create a script." })),
  name: str(),
  description: opt(str()),
  code: str({ description: "Plain browser JavaScript." }),
  matches: opt(
    arr(str(), {
      description: "HTTP(S) match patterns. Default for a new script: the active tab's site.",
    }),
  ),
  runAt: opt(RunAtSchema),
  enabled: opt(bool({ description: "Default: true." })),
});

export const UserScriptsStatusSchema = obj({
  available: bool(),
  error: opt(str()),
});

export type RunAt = Static<typeof RunAtSchema>;
export type UserScript = Static<typeof UserScriptSchema>;
export type UserScriptSummary = Static<typeof UserScriptSummarySchema>;
export type UserScriptDetails = Static<typeof UserScriptDetailsSchema>;
export type SaveUserScript = Static<typeof SaveUserScriptSchema>;
export type UserScriptsStatus = Static<typeof UserScriptsStatusSchema>;
