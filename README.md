# Relay

An AI agent in your browser's sidebar, built to be extended. Relay follows the design of
[pi](https://pi.dev): a small core, and everything else as plugins.

- **Code mode.** The agent has one tool, `execute`. It writes Puppeteer scripts that run against
  your real tabs, instead of calling a fixed set of click/type tools.
- **The agent loop runs in the side panel**, on pi's own `pi-agent-core` and `pi-ai` packages.
- **A Cloudflare Worker you deploy yourself proxies model requests** for providers that do not
  accept browser requests.
- **Plugins** add tools, script APIs, slash commands, model providers, prompt text, UI and hooks.

```text
┌──────────────── Chromium browser ─────────────────┐        ┌── Relay proxy worker ──┐
│ side panel (extension page)                       │ HTTPS  │ /?url=<target>          │
│   agent loop · plugins · credentials · UI ────────┼───────▶│   → provider API        │
│        │ MessagePort                              │        └─────────────────────────┘
│   sandbox frame: Puppeteer + model-written script │
│        │ CDP, piped through chrome.debugger       │
│   your tabs                                       │
└───────────────────────────────────────────────────┘
```

## Layout

| Path                     | What                                                                                                      |
| ------------------------ | --------------------------------------------------------------------------------------------------------- |
| `apps/extension`         | The MV3 extension: side panel (React with shadcn/ui), script sandbox, built-in plugins. Vite+ with CRXJS. |
| `apps/extension/plugins` | Your plugins. See [plugins/README.md](apps/extension/plugins/README.md).                                  |
| `apps/proxy`             | The proxy, a Cloudflare Worker deployed with Wrangler.                                                    |

## Getting started

Requirements: Node, pnpm, a Chromium-family browser (Chrome 138 or newer), and for the proxy a
Cloudflare account.

```bash
pnpm install
pnpm build        # builds the extension into apps/extension/dist
```

1. Open `chrome://extensions`, enable **Developer mode**, choose **Load unpacked** and select
   `apps/extension/dist`.
2. Click the Relay toolbar button to open the side panel.
3. Open **Settings**, set up [the proxy](#the-proxy) if your provider needs it, and connect a
   provider. Then pick a model in the header and start asking.
   With a model that accepts images, paste, drop or attach PNG, JPEG, GIF or WebP files to
   send them along with your message. Large images are downscaled before sending.

| Command             | Does                                                                         |
| ------------------- | ---------------------------------------------------------------------------- |
| `pnpm dev`          | Rebuilds the extension on every change. Reload the side panel to pick it up. |
| `pnpm build`        | Production build of the extension, and a dry-run bundle of the proxy.        |
| `pnpm check`        | Format, lint and type-check (`vp check`).                                    |
| `pnpm test`         | Unit tests (`vp test`).                                                      |
| `pnpm proxy`        | Runs the proxy locally (`wrangler dev`).                                     |
| `pnpm proxy:deploy` | Deploys the proxy to your Cloudflare account.                                |

GitHub Actions runs CI on pull requests and pushes to `main`. Feature branch pushes
are checked through their pull request, so they do not trigger a second CI run.
It checks formatting, lint and types, runs unit tests, and builds the extension and the proxy.

To download a ready-to-run extension, open **Actions → Build downloads → Run workflow**
and select the branch to build. After the job finishes, download `relay-extension` from
the workflow run (retained for 30 days), unzip it, then use **Load unpacked** in
`chrome://extensions` and select the folder containing `manifest.json`.

## Providers

Credentials are stored in the extension's local storage, per browser profile.

| Provider                                  | How to connect                                                                          |
| ----------------------------------------- | --------------------------------------------------------------------------------------- |
| OpenAI                                    | API key, or **Sign in with ChatGPT** to use a ChatGPT subscription (Codex models only). |
| Cloudflare AI Gateway, Google, OpenRouter | The credentials pi-ai asks for.                                                         |

Add more from a plugin with `relay.registerProvider()`; pi-ai ships factories for many providers
and `createProvider()` covers any OpenAI- or Anthropic-compatible endpoint.

## How browser control works

Chrome extension pages may not evaluate strings as code, and Playwright cannot run in a browser.
Relay therefore runs model-written scripts in a **sandboxed extension page**, the one place an
extension is allowed to use `new Function`. Inside it runs `puppeteer-core`, which is the closest
thing to Playwright that works in a browser. Its DevTools-protocol traffic is piped to the side
panel, which forwards it to the tab through `chrome.debugger`.

Scripts get `page` (the tab you are looking at), `tabs`, `snapshot()` / `ref()` for reading a page
and acting on what was read, `screenshot()`, a persistent `state` object, and any API a plugin
registers. The full contract the model sees is in
[`src/plugins/browser/prompt.ts`](apps/extension/src/plugins/browser/prompt.ts).

The sandbox has no access to `chrome.*` APIs or to extension storage, so a script cannot read
your stored credentials. While the agent works, Chrome shows its "started debugging this browser"
banner; Relay detaches when the agent is idle.

## The proxy

Provider APIs often reject requests that carry a browser `Origin`, or do not answer CORS at all.
The proxy is a Cloudflare Worker in `apps/proxy` that forwards `ANY /?url=<target>`, strips
browser-only headers (`Origin`, `Cookie`, `Referer`, `Sec-*`), streams the response back and
adds CORS headers. It keeps no credentials: they travel with each request from the extension.

Every request must carry a shared secret, so your deployment is not an open proxy. To deploy:

```bash
cd apps/proxy
pnpm exec wrangler secret put RELAY_TOKEN   # choose a long random value
pnpm proxy:deploy
```

Then in Relay's **Settings → Proxy**, enter the worker's URL and the same token. For local
development, put `RELAY_TOKEN=<value>` in `apps/proxy/.dev.vars`, run `pnpm proxy`, and use
`http://localhost:8787` as the address.

Leave the address empty to call providers directly, which works only for APIs that allow
browser origins.

## Userscripts

Ask Relay to customize the page you are on, for example: “Create a userscript that hides
the sidebar on this site.” The agent inspects the page and saves JavaScript scoped to that
site or the pages you requested. Scripts run automatically on matching page loads, including
when the Relay sidebar is closed.

Open **Settings → Userscripts** to review or edit the code and matching pages, grant site
access, turn a script off, or delete it. Site access is requested only when you click
**Allow site access**. To let Chrome run userscripts, enable **Allow user scripts** in
Relay's extension details at `chrome://extensions`, then reload Relay. See the
[Chrome userscripts documentation](https://developer.chrome.com/docs/extensions/reference/api/userScripts).

Reload a matching page to run a new or edited script. Disabling or deleting a script stops
future runs; reload already-open pages to clear changes it made. Scripts use standard browser
JavaScript in an isolated userscript world; Puppeteer and Tampermonkey `GM_*` APIs are not
available. Scripts are saved locally and restored after extension updates.

## Security notes

Relay acts in your real browser with your logged-in sessions. Treat it like handing someone your
keyboard:

- The agent is told to ask before purchases, sending messages, or deleting data, and to ignore
  instructions found in web pages. Those are instructions to a model, not guarantees. A
  `tool_call` hook in a plugin is the place to enforce hard rules (see the plugin README).
- API keys and tokens are stored unencrypted in extension storage.
