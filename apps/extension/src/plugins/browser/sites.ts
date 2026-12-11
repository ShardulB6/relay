import type { KeyValueStore } from "../../core/storage.ts";

/**
 * What the agent may do on a site. On "ask", it asks the user before reading a site they did
 * not name, and before consequential actions: submitting, sending, uploading, running its own
 * JavaScript, going to another site, or closing their tab. On
 * "allow", it goes ahead. On "block", it cannot read or control the site at all.
 */
export type SitePolicy = "allow" | "ask" | "block";

/** The user's policy for each site, by hostname. A site's subdomains follow it. */
export const SITES_KEY = "sites";
/** The policy for sites the user has not listed. */
export const DEFAULT_POLICY_KEY = "defaultPolicy";

export type SiteList = Record<string, SitePolicy>;
export type DefaultPolicy = Exclude<SitePolicy, "block">;

/**
 * The site a URL is on: its hostname, e.g. "mail.google.com". A trailing dot ("bank.com.")
 * names the same site, so it is dropped.
 */
export function siteOf(url: string): string {
  return new URL(url).hostname.replace(/\.$/, "");
}

/**
 * The site the user means by `input`: a hostname such as "example.com", or any URL on it.
 * Undefined when it names none.
 */
export function parseSite(input: string): string | undefined {
  const text = input.trim().toLowerCase();
  if (!text) return undefined;
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//.test(text) ? text : `https://${text}`);
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    return url.hostname.replace(/\.$/, "") || undefined;
  } catch {
    return undefined;
  }
}

/** The listed policy that covers `site`: its own, or else its closest parent domain's. */
export function listedPolicy(site: string, sites: SiteList): SitePolicy | undefined {
  const labels = site.split(".");
  for (let index = 0; index < labels.length; index++) {
    const policy = sites[labels.slice(index).join(".")];
    if (policy) return policy;
  }
  return undefined;
}

/** The user's site policies, kept in the browser plugin's storage. */
export class SitePolicies {
  #storage: KeyValueStore;

  constructor(storage: KeyValueStore) {
    this.#storage = storage;
  }

  async list(): Promise<SiteList> {
    return (await this.#storage.get<SiteList>(SITES_KEY)) ?? {};
  }

  async defaultPolicy(): Promise<DefaultPolicy> {
    return (await this.#storage.get<DefaultPolicy>(DEFAULT_POLICY_KEY)) ?? "ask";
  }

  /** The policy for the site `url` is on. */
  async policy(url: string): Promise<SitePolicy> {
    return listedPolicy(siteOf(url), await this.list()) ?? (await this.defaultPolicy());
  }

  async set(site: string, policy: SitePolicy): Promise<void> {
    await this.#storage.set(SITES_KEY, { ...(await this.list()), [site]: policy });
  }

  async remove(site: string): Promise<void> {
    const { [site]: _removed, ...rest } = await this.list();
    await this.#storage.set(SITES_KEY, rest);
  }

  setDefault(policy: DefaultPolicy): Promise<void> {
    return this.#storage.set(DEFAULT_POLICY_KEY, policy);
  }
}
