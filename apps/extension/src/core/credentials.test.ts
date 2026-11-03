import type { Credential } from "@earendil-works/pi-ai";
import { expect, test } from "vite-plus/test";

import { StoredCredentials } from "./credentials.ts";
import { chromeStore } from "./storage.ts";

const signIn = (refresh: string): Credential => ({
  type: "oauth",
  access: "a",
  refresh,
  expires: 0,
});

test("take returns the credential it deleted, after a refresh already in flight", async () => {
  const credentials = new StoredCredentials(chromeStore("credential-test"));
  await credentials.modify("openai", async () => signIn("r1"));

  let finishRefresh!: () => void;
  const paused = new Promise<void>((resolve) => (finishRefresh = resolve));
  let refreshStarted!: () => void;
  const started = new Promise<void>((resolve) => (refreshStarted = resolve));
  const refresh = credentials.modify("openai", async () => {
    refreshStarted();
    await paused;
    return signIn("r2");
  });
  await started;

  const taken = credentials.take("openai");
  finishRefresh();
  await refresh;

  // The rotated token is the one removed, so it is the one revoked.
  expect(await taken).toMatchObject({ refresh: "r2" });
  expect(await credentials.read("openai")).toBeUndefined();
  expect(await credentials.take("openai")).toBeUndefined();
});
