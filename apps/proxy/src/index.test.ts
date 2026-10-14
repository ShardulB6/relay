import { afterEach, expect, test, vi } from "vite-plus/test";

import proxy from "./index.ts";

const TOKEN_HEADER = "x-relay-token";

const env = { RELAY_TOKEN: "secret" };
const TARGET = "https://api.example.com/v1/chat?stream=true";

function proxied(init: RequestInit = {}, target = TARGET) {
  const headers = new Headers(init.headers);
  if (!headers.has(TOKEN_HEADER)) headers.set(TOKEN_HEADER, env.RELAY_TOKEN);
  return new Request(`https://proxy.test/?url=${encodeURIComponent(target)}`, {
    ...init,
    headers,
  });
}

function stubUpstream(response = new Response("ok")) {
  const upstream = vi.fn<typeof fetch>().mockResolvedValue(response);
  vi.stubGlobal("fetch", upstream);
  return upstream;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

test("forwards the request without browser headers", async () => {
  const upstream = stubUpstream();
  const response = await proxy.fetch(
    proxied({
      method: "POST",
      body: '{"model":"m"}',
      headers: {
        authorization: "Bearer sk-test",
        "content-type": "application/json",
        origin: "chrome-extension://abc",
        cookie: "session=1",
        "sec-fetch-mode": "cors",
        "cf-connecting-ip": "203.0.113.1",
      },
    }),
    env,
  );

  expect(response.status).toBe(200);
  expect(await response.text()).toBe("ok");
  const [url, init] = upstream.mock.calls[0]!;
  expect((url as URL).href).toBe(TARGET);
  expect(init?.method).toBe("POST");
  expect(new TextDecoder().decode(init?.body as ArrayBuffer)).toBe('{"model":"m"}');
  expect(Object.fromEntries(init?.headers as Headers)).toEqual({
    authorization: "Bearer sk-test",
    "content-type": "application/json",
  });
});

test("replaces upstream cookies and CORS headers with its own", async () => {
  stubUpstream(
    new Response("data: {}\n\n", {
      status: 201,
      headers: {
        "content-type": "text/event-stream",
        "set-cookie": "tracking=1",
        "access-control-allow-origin": "https://platform.example.com",
      },
    }),
  );
  const response = await proxy.fetch(proxied(), env);

  expect(response.status).toBe(201);
  expect(response.headers.get("content-type")).toBe("text/event-stream");
  expect(response.headers.get("set-cookie")).toBeNull();
  expect(response.headers.get("access-control-allow-origin")).toBe("*");
});

test("answers preflights without the token", async () => {
  const upstream = stubUpstream();
  const response = await proxy.fetch(
    new Request(`https://proxy.test/?url=${encodeURIComponent(TARGET)}`, {
      method: "OPTIONS",
      headers: { "access-control-request-headers": "authorization, x-relay-token" },
    }),
    env,
  );

  expect(response.status).toBe(204);
  expect(response.headers.get("access-control-allow-headers")).toBe("authorization, x-relay-token");
  expect(upstream).not.toHaveBeenCalled();
});

test("rejects requests without the right token", async () => {
  const upstream = stubUpstream();

  const wrong = await proxy.fetch(proxied({ headers: { [TOKEN_HEADER]: "guess" } }), env);
  expect(wrong.status).toBe(401);
  // The extension must be able to read the error.
  expect(wrong.headers.get("access-control-allow-origin")).toBe("*");

  const unconfigured = await proxy.fetch(proxied(), {});
  expect(unconfigured.status).toBe(500);
  expect(upstream).not.toHaveBeenCalled();
});

test("only forwards to http(s) URLs", async () => {
  const upstream = stubUpstream();
  for (const target of ["file:///etc/passwd", "/relative", ""]) {
    const response = await proxy.fetch(proxied({}, target), env);
    expect(response.status).toBe(400);
  }
  expect(upstream).not.toHaveBeenCalled();
});

test("reports an unreachable upstream", async () => {
  vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockRejectedValue(new TypeError("network down")));
  const response = await proxy.fetch(proxied(), env);

  expect(response.status).toBe(502);
  expect(await response.json()).toEqual({
    error: { message: "The Relay proxy could not reach api.example.com: TypeError: network down" },
  });
});
