/**
 * Relay proxy, a Cloudflare Worker.
 *
 * `ANY /?url=<target>` forwards the request to `target` without browser-only headers, streams
 * the response back and adds CORS headers, so provider APIs that reject browser origins can be
 * called from the side panel. Provider credentials travel with each request; the proxy keeps
 * none. Every request must carry the `RELAY_TOKEN` secret in `x-relay-token`, so a deployment
 * is not an open proxy.
 */

export interface Env {
  RELAY_TOKEN?: string;
}

const TOKEN_HEADER = "x-relay-token";

/** Headers that describe the browser, the client or the hop rather than the API call. */
const DROPPED_REQUEST_HEADERS =
  /^(host|origin|referer|cookie|connection|content-length|x-real-ip|x-forwarded-.*|cf-.*|sec-.*|x-relay-token)$/;
/** Upstream cookies are not wanted, and the upstream CORS policy is replaced by ours. */
const DROPPED_RESPONSE_HEADERS = /^(set-cookie|access-control-.*)$/;

function withCors(response: Response): Response {
  response.headers.set("access-control-allow-origin", "*");
  response.headers.set("access-control-expose-headers", "*");
  return response;
}

function error(status: number, message: string): Response {
  return withCors(Response.json({ error: { message } }, { status }));
}

function preflight(request: Request): Response {
  return withCors(
    new Response(null, {
      status: 204,
      headers: {
        "access-control-allow-methods": "*",
        // A wildcard would not cover `Authorization`, so echo what the browser asks for.
        "access-control-allow-headers":
          request.headers.get("access-control-request-headers") ?? "*",
        "access-control-max-age": "86400",
      },
    }),
  );
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return new Uint8Array(digest).toString();
}

/** Compares digests, so how long the comparison takes says nothing about the token. */
async function authorized(request: Request, token: string): Promise<boolean> {
  const given = request.headers.get(TOKEN_HEADER);
  return given !== null && (await sha256(given)) === (await sha256(token));
}

function parseTarget(url: string | null): URL | undefined {
  const target = URL.parse(url ?? "");
  return target?.protocol === "http:" || target?.protocol === "https:" ? target : undefined;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    // Browsers send preflights without custom headers, so these cannot require the token.
    if (request.method === "OPTIONS") return preflight(request);
    if (!env.RELAY_TOKEN) return error(500, "RELAY_TOKEN is not set on the Relay proxy.");
    if (!(await authorized(request, env.RELAY_TOKEN))) {
      return error(401, "The Relay proxy token is missing or wrong.");
    }
    const target = parseTarget(new URL(request.url).searchParams.get("url"));
    if (!target) return error(400, "The `url` parameter must be an absolute http(s) URL.");

    const headers = new Headers();
    for (const [name, value] of request.headers) {
      if (!DROPPED_REQUEST_HEADERS.test(name)) headers.set(name, value);
    }
    let upstream: Response;
    try {
      upstream = await fetch(target, {
        method: request.method,
        headers,
        // Buffered so the upstream request carries a Content-Length.
        body: request.body ? await request.arrayBuffer() : null,
      });
    } catch (cause) {
      return error(502, `The Relay proxy could not reach ${target.host}: ${String(cause)}`);
    }

    const responseHeaders = new Headers();
    for (const [name, value] of upstream.headers) {
      if (!DROPPED_RESPONSE_HEADERS.test(name)) responseHeaders.append(name, value);
    }
    // Streamed, so server-sent events reach the side panel as they arrive.
    return withCors(
      new Response(upstream.body, {
        status: upstream.status,
        statusText: upstream.statusText,
        headers: responseHeaders,
      }),
    );
  },
};
