import type { KeyValueStore } from "../../core/storage.ts";
import type {
  SaveUserScript,
  UserScript,
  UserScriptDetails,
  UserScriptSummary,
  UserScriptsRequest,
  UserScriptsStatus,
} from "./protocol.ts";

const ID_PREFIX = "relay-userscript-";
const RUN_AT = ["document_start", "document_end", "document_idle"];

interface RegisteredState {
  status: UserScriptsStatus;
  scripts: chrome.userScripts.RegisteredUserScript[];
}

export const USER_SCRIPTS_SETUP =
  'Enable "Allow user scripts" in Relay’s extension details (chrome://extensions), then reload Relay. In Chrome versions before 138, enable Developer mode instead.';

/** Only HTTP(S) scripts are supported; exclude broad all-sites patterns by default. */
export function validateMatches(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error("Provide at least one HTTP(S) match pattern.");
  }
  for (const pattern of value) {
    if (typeof pattern !== "string") throw new Error("Match patterns must be strings.");
    const match = /^(https?|\*):\/\/([^/]+)(\/.*)$/.exec(pattern);
    if (!match) throw new Error(`Invalid HTTP(S) match pattern: ${pattern}`);
    const host = match[2]!;
    const domain = host.startsWith("*.") ? host.slice(2) : host;
    if (
      domain !== "*" &&
      (!domain || /[^a-zA-Z0-9.-]/.test(domain) || domain.includes("..") || domain.includes("*"))
    ) {
      throw new Error(`Invalid match-pattern host: ${host}`);
    }
  }
  return [...new Set(value as string[])];
}

export function siteMatch(url: string): string {
  const parsed = new URL(url);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Open a regular HTTP(S) page before creating a userscript.");
  }
  return validateMatches([`${parsed.protocol}//${parsed.hostname}/*`])[0]!;
}

/** Host permissions apply to the whole origin, independently of the script's path scope. */
export function permissionOrigins(matches: readonly string[]): string[] {
  return [
    ...new Set(
      matches.map(
        (pattern) => pattern.slice(0, pattern.indexOf("/", pattern.indexOf("://") + 3)) + "/*",
      ),
    ),
  ];
}

function registration(script: UserScript): chrome.userScripts.RegisteredUserScript {
  return {
    id: script.id,
    matches: script.matches,
    js: [{ code: script.code }],
    runAt: script.runAt,
    world: "USER_SCRIPT",
    allFrames: false,
  };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** All reads and writes run in the service worker, serialized across side panels. */
export class UserScriptManager {
  #store: KeyValueStore;
  #queue: Promise<unknown> = Promise.resolve();
  #errors = new Map<string, string>();

  constructor(store: KeyValueStore) {
    this.#store = store;
  }

  handle(request: UserScriptsRequest): Promise<unknown> {
    const task = this.#queue.then(() => this.#handle(request));
    this.#queue = task.catch(() => {});
    return task;
  }

  async #scripts(): Promise<UserScript[]> {
    return (await this.#store.get<UserScript[]>("scripts")) ?? [];
  }

  async #registered(): Promise<RegisteredState> {
    try {
      const scripts = await chrome.userScripts.getScripts();
      return { status: { available: true }, scripts };
    } catch {
      return { status: { available: false, error: USER_SCRIPTS_SETUP }, scripts: [] };
    }
  }

  async #pluginEnabled(): Promise<boolean> {
    const settings = (await chrome.storage.local.get("relay:settings"))["relay:settings"] as
      | { disabledPlugins?: string[] }
      | undefined;
    return !settings?.disabledPlugins?.includes("userscripts");
  }

  async #summary(script: UserScript, registered: RegisteredState): Promise<UserScriptSummary> {
    const { code: _code, ...summary } = script;
    const permissionGranted = await chrome.permissions.contains({
      origins: permissionOrigins(script.matches),
    });
    return {
      ...summary,
      registered: registered.scripts.some((item) => item.id === script.id),
      permissionGranted,
      error: this.#errors.get(script.id) ?? registered.status.error,
    };
  }

  async #sync(): Promise<UserScriptsStatus> {
    const registered = await this.#registered();
    if (!registered.status.available) return registered.status;
    const scripts = await this.#scripts();
    const pluginEnabled = await this.#pluginEnabled();
    const desired = new Map<string, UserScript>();
    for (const script of scripts) {
      if (
        pluginEnabled &&
        script.enabled &&
        (await chrome.permissions.contains({ origins: permissionOrigins(script.matches) }))
      ) {
        desired.set(script.id, script);
      }
    }
    const remove = registered.scripts
      .filter((item) => item.id.startsWith(ID_PREFIX) && !desired.has(item.id))
      .map((item) => item.id);
    if (remove.length) await chrome.userScripts.unregister({ ids: remove });
    for (const script of desired.values()) {
      try {
        const current = registered.scripts.find((item) => item.id === script.id);
        const next = registration(script);
        if (!current) await chrome.userScripts.register([next]);
        else if (
          JSON.stringify(current.js) !== JSON.stringify(next.js) ||
          JSON.stringify(current.matches) !== JSON.stringify(next.matches) ||
          current.runAt !== next.runAt ||
          current.world !== next.world ||
          current.allFrames !== next.allFrames
        ) {
          await chrome.userScripts.update([next]);
        }
        this.#errors.delete(script.id);
      } catch (error) {
        this.#errors.set(script.id, errorText(error));
      }
    }
    return registered.status;
  }

  async #save(input: SaveUserScript): Promise<UserScriptDetails> {
    if (!input || typeof input.name !== "string" || !input.name.trim()) {
      throw new Error("A userscript needs a name.");
    }
    if (typeof input.code !== "string" || !input.code.trim()) {
      throw new Error("A userscript needs JavaScript code.");
    }
    if (input.description !== undefined && typeof input.description !== "string") {
      throw new Error("The description must be a string.");
    }
    if (input.enabled !== undefined && typeof input.enabled !== "boolean") {
      throw new Error("enabled must be a boolean.");
    }
    if (input.runAt !== undefined && !RUN_AT.includes(input.runAt)) {
      throw new Error("runAt must be document_start, document_end, or document_idle.");
    }
    const scripts = await this.#scripts();
    const previous = input.id === undefined ? undefined : scripts.find((s) => s.id === input.id);
    if (input.id !== undefined && !previous) throw new Error(`Unknown userscript: ${input.id}`);
    let matches = input.matches ?? previous?.matches;
    if (matches === undefined) {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      matches = [siteMatch(tab?.url ?? "")];
    }
    const now = Date.now();
    const script: UserScript = {
      id: previous?.id ?? `${ID_PREFIX}${crypto.randomUUID()}`,
      name: input.name.trim(),
      description: input.description ?? previous?.description ?? "",
      code: input.code,
      matches: validateMatches(matches),
      runAt: input.runAt ?? previous?.runAt ?? "document_idle",
      enabled: input.enabled ?? previous?.enabled ?? true,
      createdAt: previous?.createdAt ?? now,
      updatedAt: now,
    };
    const registered = await this.#registered();
    // Let Chrome parse the code before replacing a working saved script whenever possible.
    if (registered.status.available) {
      const exists = registered.scripts.some((item) => item.id === script.id);
      if (
        script.enabled &&
        (await this.#pluginEnabled()) &&
        (await chrome.permissions.contains({ origins: permissionOrigins(script.matches) }))
      ) {
        if (exists) await chrome.userScripts.update([registration(script)]);
        else await chrome.userScripts.register([registration(script)]);
      } else if (exists) {
        await chrome.userScripts.unregister({ ids: [script.id] });
      }
    }
    await this.#store.set(
      "scripts",
      previous ? scripts.map((s) => (s.id === script.id ? script : s)) : [...scripts, script],
    );
    this.#errors.delete(script.id);
    return { ...(await this.#summary(script, await this.#registered())), code: script.code };
  }

  async #handle(request: UserScriptsRequest): Promise<unknown> {
    switch (request.method) {
      case "status":
        return (await this.#registered()).status;
      case "sync":
        return this.#sync();
      case "list": {
        await this.#sync();
        const registered = await this.#registered();
        return Promise.all(
          (await this.#scripts()).map((script) => this.#summary(script, registered)),
        );
      }
      case "get": {
        const script = (await this.#scripts()).find((s) => s.id === request.id);
        if (!script) throw new Error(`Unknown userscript: ${request.id}`);
        return { ...(await this.#summary(script, await this.#registered())), code: script.code };
      }
      case "save":
        return this.#save(request.script);
      case "setEnabled": {
        if (typeof request.enabled !== "boolean") throw new Error("enabled must be a boolean.");
        const script = (await this.#scripts()).find((s) => s.id === request.id);
        if (!script) throw new Error(`Unknown userscript: ${request.id}`);
        return this.#save({ ...script, enabled: request.enabled });
      }
      case "remove": {
        const scripts = await this.#scripts();
        if (!scripts.some((script) => script.id === request.id)) {
          throw new Error(`Unknown userscript: ${request.id}`);
        }
        const registered = await this.#registered();
        if (registered.scripts.some((script) => script.id === request.id)) {
          await chrome.userScripts.unregister({ ids: [request.id] });
        }
        await this.#store.set(
          "scripts",
          scripts.filter((script) => script.id !== request.id),
        );
        this.#errors.delete(request.id);
        return {
          removed: request.id,
          message: "Reload affected tabs to clear changes already applied.",
        };
      }
      default:
        throw new Error("Unknown userscript method.");
    }
  }
}
