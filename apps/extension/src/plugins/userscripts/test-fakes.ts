import { vi } from "vite-plus/test";

import { chromeStore } from "../../core/storage.ts";
import { SCRIPTS_KEY, type UserScript } from "./protocol.ts";

type Registered = chrome.userScripts.RegisteredUserScript;

/** The scripts in the plugin's storage. */
export const storedScripts = async () =>
  (await chromeStore("plugin:userscripts").get<UserScript[]>(SCRIPTS_KEY)) ?? [];

/**
 * Chrome's userScripts API over `registrations`. Like Chrome, it refuses code that does not
 * parse (here, the code "invalid code"), a second registration of an id, and an update of an
 * id that is not registered.
 */
export function fakeUserScripts() {
  const registrations = new Map<string, Registered>();
  const write = (registered: boolean) =>
    vi.fn(async (scripts: Registered[]) => {
      for (const script of scripts) {
        if (script.js?.some((source) => source.code === "invalid code")) {
          throw new Error("Script parsing failed");
        }
        if (registrations.has(script.id) !== registered) {
          throw new Error(registered ? "Unknown registration" : "Duplicate registration");
        }
        registrations.set(script.id, structuredClone(script));
      }
    });
  const api = {
    getScripts: vi.fn(async () => structuredClone([...registrations.values()])),
    register: write(false),
    update: write(true),
    unregister: vi.fn(async ({ ids }: { ids: string[] }) => {
      for (const id of ids) registrations.delete(id);
    }),
  };
  return { registrations, api };
}
