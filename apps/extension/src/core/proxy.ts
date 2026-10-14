import type { Store } from "jotai";

import { settingsAtom } from "./settings.ts";

/**
 * A `fetch` that sends http(s) requests through the Relay proxy worker when one is configured.
 * The worker strips browser-only headers and answers CORS, which some provider APIs need.
 */
export function proxyFetch(store: Store): typeof fetch {
  return async (input, init) => {
    const request = new Request(input, init);
    const { proxyUrl, proxyToken } = store.get(settingsAtom);
    if (!proxyUrl || !/^https?:/.test(request.url)) return fetch(request);

    const target = new URL(proxyUrl);
    target.searchParams.set("url", request.url);
    const headers = new Headers(request.headers);
    headers.set("x-relay-token", proxyToken);
    try {
      return await fetch(target, {
        method: request.method,
        headers,
        // Buffered: Chrome only streams request bodies over HTTP/2.
        body: request.body ? await request.arrayBuffer() : null,
        signal: request.signal,
      });
    } catch (error) {
      if (error instanceof TypeError && !request.signal.aborted) {
        throw new Error(
          `Could not reach the Relay proxy at ${proxyUrl}. Check the address in settings.`,
          { cause: error },
        );
      }
      throw error;
    }
  };
}
