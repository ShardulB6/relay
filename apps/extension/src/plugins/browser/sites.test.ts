import { expect, test } from "vite-plus/test";

import { chromeStore } from "../../core/storage.ts";
import { listedPolicy, parseSite, SitePolicies } from "./sites.ts";

test("a site is named by a hostname or any URL on it", () => {
  expect(parseSite("Example.com")).toBe("example.com");
  expect(parseSite(" https://mail.example.com/inbox?x=1 ")).toBe("mail.example.com");
  expect(parseSite("example.com/path")).toBe("example.com");
  expect(parseSite("example.com.")).toBe("example.com");
  expect(parseSite("")).toBeUndefined();
  expect(parseSite("chrome://settings")).toBeUndefined();
  expect(parseSite("not a site")).toBeUndefined();
});

test("a site's rule covers its subdomains, and the closest rule wins", () => {
  const sites = { "example.com": "block", "docs.example.com": "allow" } as const;
  expect(listedPolicy("example.com", sites)).toBe("block");
  expect(listedPolicy("mail.example.com", sites)).toBe("block");
  expect(listedPolicy("a.docs.example.com", sites)).toBe("allow");
  expect(listedPolicy("notexample.com", sites)).toBeUndefined();
});

test("sites the user has not listed follow the default, which starts as ask", async () => {
  const policies = new SitePolicies(chromeStore("plugin:browser"));
  expect(await policies.policy("https://example.com/")).toBe("ask");
  await policies.setDefault("allow");
  expect(await policies.policy("https://example.com/")).toBe("allow");
  await policies.set("example.com", "block");
  expect(await policies.policy("https://www.example.com/")).toBe("block");
  // A trailing dot names the same site.
  expect(await policies.policy("https://example.com./")).toBe("block");
  await policies.remove("example.com");
  expect(await policies.list()).toEqual({});
});
