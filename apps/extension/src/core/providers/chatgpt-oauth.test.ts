import { afterEach, expect, test, vi } from "vite-plus/test";

import type { ProviderAuthInteraction } from "@earendil-works/pi-ai";

import {
  chatgptModels,
  chatgptOAuth,
  issuedClientItem,
  parseCallback,
  revokeChatgpt,
} from "./chatgpt-oauth.ts";

afterEach(async () => {
  vi.unstubAllGlobals();
  await issuedClientItem.removeValue();
});

const CALLBACK = "http://127.0.0.1:1455/auth/callback";

test("reads the code and issued client id from the redirect", () => {
  expect(parseCallback(`${CALLBACK}?code=abc&state=s1&client_id=client-9`, "s1")).toEqual({
    code: "abc",
    clientId: "client-9",
  });
});

test("rejects a wrong state, a provider error, or an unrelated URL", () => {
  expect(() => parseCallback(`${CALLBACK}?code=abc&state=other&client_id=c`, "s1")).toThrow(
    "state mismatch",
  );
  expect(() => parseCallback(`${CALLBACK}?error=access_denied`, "s1")).toThrow("access_denied");
  expect(() => parseCallback("https://evil.example/auth/callback?code=abc&state=s1", "s1")).toThrow(
    "must start with",
  );
  expect(() => parseCallback("not a url", "s1")).toThrow("full callback URL");
});

test("a ChatGPT sign-in is offered only the Codex models; an API key gets them all", () => {
  const models = [{ id: "gpt-4" }, { id: "gpt-6.1-sol" }, { id: "o3" }];
  const signIn = { type: "oauth" as const, access: "a", refresh: "r", expires: 0 };

  expect(chatgptModels(models, signIn)).toEqual([{ id: "gpt-6.1-sol" }]);
  expect(chatgptModels(models, { type: "api_key", key: "sk-test" })).toEqual(models);
  expect(chatgptModels(models, undefined)).toEqual(models);
});

test("revokes the refresh token with the client id it was issued to", async () => {
  const fetch = vi.fn(async () => new Response(null, { status: 200 }));
  vi.stubGlobal("fetch", fetch);
  await revokeChatgpt({ type: "oauth", access: "a", refresh: "r1", expires: 0, clientId: "c9" });

  expect(fetch).toHaveBeenCalledWith("https://auth.openai.com/api/accounts/oauth/revoke", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: "token=r1&token_type_hint=refresh_token&client_id=c9",
  });
});

test("a rejected revocation is reported", async () => {
  vi.stubGlobal("fetch", async () => new Response("invalid_client", { status: 401 }));
  await expect(
    revokeChatgpt({ type: "oauth", access: "a", refresh: "r1", expires: 0, clientId: "c9" }),
  ).rejects.toThrow("(401): invalid_client");
});

test("a reused client may be left out of the callback", () => {
  expect(parseCallback(`${CALLBACK}?code=abc&state=s1`, "s1", "client-9")).toEqual({
    code: "abc",
    clientId: "client-9",
  });
  expect(() => parseCallback(`${CALLBACK}?code=abc&state=s1`, "s1")).toThrow("issued client ID");
});

const DEVICE = { getDeviceId: () => "6f1c2b9e-3a4d-4e5f-8a7b-1c2d3e4f5a6b" };

/**
 * Sign in, answering the authorize URL with `callback(state)` pasted by the user. Returns the
 * client_id the authorize URL asked for.
 */
async function signIn(callback: (state: string) => string): Promise<string | null> {
  vi.stubGlobal("chrome", {
    tabs: { onUpdated: { addListener: vi.fn(), removeListener: vi.fn() } },
  });
  vi.stubGlobal("fetch", async () =>
    Response.json({
      access_token: "a",
      refresh_token: "r",
      expires_in: 3600,
      scope: "openid chatgpt.tokens.use.direct",
    }),
  );
  let authorize: URL | undefined;
  const interaction: ProviderAuthInteraction = {
    signal: new AbortController().signal,
    notify: (event) => {
      if (event.type === "auth_url") authorize = new URL(event.url);
    },
    prompt: async () => callback(authorize!.searchParams.get("state")!),
  };
  await chatgptOAuth().login(interaction, DEVICE);
  return authorize!.searchParams.get("client_id");
}

test("a sign-in reuses the client the last one registered", async () => {
  const first = await signIn((state) => `${CALLBACK}?code=c&state=${state}&client_id=issued-1`);
  expect(first).toBe("dynamic_agent_client");
  expect(await issuedClientItem.getValue()).toBe("issued-1");

  const second = await signIn((state) => `${CALLBACK}?code=c&state=${state}`);
  expect(second).toBe("issued-1");
  expect(await issuedClientItem.getValue()).toBe("issued-1");
});

test("a failed sign-in with a reused client forgets it", async () => {
  await issuedClientItem.setValue("issued-1");
  await expect(signIn(() => `${CALLBACK}?error=invalid_client`)).rejects.toThrow("invalid_client");
  expect(await issuedClientItem.getValue()).toBeNull();
});
