import { expect, test } from "vite-plus/test";

import { parseCallback } from "./chatgpt-oauth.ts";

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
