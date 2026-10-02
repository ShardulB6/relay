import type { Provider } from "@earendil-works/pi-ai";
import { cloudflareAIGatewayProvider } from "@earendil-works/pi-ai/providers/cloudflare-ai-gateway";
import { googleProvider } from "@earendil-works/pi-ai/providers/google";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter";

import { definePlugin } from "../../core/plugin.ts";
import { chatgptModels, chatgptOAuth } from "./chatgpt-oauth.ts";

/**
 * pi-ai's OAuth logins start a local callback server, which only works in Node. Offer API-key
 * auth only, unless a browser-capable flow is supplied.
 */
function forBrowser(provider: Provider, oauth?: Provider["auth"]["oauth"]): Provider {
  return { ...provider, auth: { apiKey: provider.auth.apiKey, oauth } };
}

/** Model providers. Add another by calling `relay.registerProvider()` from your own plugin. */
export default definePlugin({
  id: "providers",
  name: "Model providers",
  description: "OpenAI (API key or ChatGPT sign-in), Cloudflare AI Gateway, Google, OpenRouter.",
  setup(relay) {
    relay.registerProvider({
      ...forBrowser(openaiProvider(), chatgptOAuth(relay.fetch)),
      filterModels: chatgptModels,
    });
    relay.registerProvider(forBrowser(cloudflareAIGatewayProvider()));
    relay.registerProvider(forBrowser(googleProvider()));
    relay.registerProvider(forBrowser(openrouterProvider()));
  },
});
