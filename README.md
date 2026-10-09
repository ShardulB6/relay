# Relay

An AI agent in your browser's sidebar, built to be extended. Relay follows the design of
[pi](https://pi.dev): a small core, and everything else as plugins.

- **Code mode.** The agent has one tool, `execute`. It writes scripts that call browser tools
  (`tools.page.click(...)`, `tools.tabs.open(...)`) against your real tabs, so one call can chain
  many actions instead of one model turn per click.
- **The agent loop runs in the side panel**, on pi's own `pi-agent-core` and `pi-ai` packages.
- **A small desktop app (Tauri) acts as the proxy** for model requests and shows which browsers
  are connected.
- **Plugins** add tools, script tools, slash commands, model providers, prompt text, UI and hooks.

```text
┌──────────────── Chromium browser ─────────────────┐        ┌──── Relay Proxy app ────┐
│ side panel (extension page)                       │  HTTP  │ 127.0.0.1:19790          │
│   agent loop · plugins · credentials · UI ────────┼───────▶│ /proxy   → provider API  │
│   script interpreter → tools → Puppeteer          │   WS   │ /connect → browser list  │
│        │ CDP through chrome.debugger              │◀──────▶│                          │
│        ▼                                          │        └──────────────────────────┘
│   your tabs                                       │
└───────────────────────────────────────────────────┘
```

## Layout

| Path                     | What                                                                                      |
| ------------------------ | ----------------------------------------------------------------------------------------- |
| `apps/extension`         | The MV3 extension: side panel (React with shadcn/ui), built-in plugins. Vite+ with CRXJS. |
| `apps/extension/plugins` | Your plugins. See [plugins/README.md](apps/extension/plugins/README.md).                  |
| `apps/proxy`             | The Tauri app. Its window UI is a Vite+ app in `src/`.                                    |
| `apps/proxy/core`        | The proxy server as a plain Rust crate, with tests and a headless binary.                 |
| `apps/proxy/src-tauri`   | The Tauri shell around the core.                                                          |

## Getting started

Requirements: Node, pnpm, a Chromium-family browser (Chrome 138 or newer), and for the proxy app
[Rust and the Tauri prerequisites](https://tauri.app/start/prerequisites/).

```bash
pnpm install
pnpm build        # builds the extension into apps/extension/dist
pnpm proxy        # runs the Relay Proxy app (tauri dev)
```

1. Open `chrome://extensions`, enable **Developer mode**, choose **Load unpacked** and select
   `apps/extension/dist`.
2. Click the Relay toolbar button to open the side panel.
3. Open **Settings** and connect a provider. Then pick a model in the header and start asking.
   With a model that accepts images, paste, drop or attach PNG, JPEG, GIF or WebP files to
   send them along with your message. Large images are downscaled before sending.

| Command                           | Does                                                                         |
| --------------------------------- | ---------------------------------------------------------------------------- |
| `pnpm dev`                        | Rebuilds the extension on every change. Reload the side panel to pick it up. |
| `pnpm build`                      | Production build of the extension and the proxy window UI.                   |
| `pnpm check`                      | Format, lint and type-check (`vp check`).                                    |
| `pnpm test`                       | Unit tests (`vp test`).                                                      |
| `pnpm proxy` / `pnpm proxy:build` | Run or package the proxy app.                                                |
| `cargo test -p relay-proxy-core`  | Proxy tests. Run from `apps/proxy`.                                          |
| `cargo run -p relay-proxy-core`   | The proxy without a window, for machines without a display.                  |

GitHub Actions runs CI on pull requests and pushes to `main`. Feature branch pushes
are checked through their pull request, so they do not trigger a second CI run.
It checks JavaScript formatting, lint and types, runs unit tests, builds both frontends,
and checks Rust formatting, lints the full Rust workspace (including the Tauri shell),
and runs the proxy tests. Rust checks use `cargo fmt --all -- --check` and
`cargo clippy --locked --workspace --all-targets -- -D warnings` from `apps/proxy`.

To download ready-to-run builds, open **Actions → Build downloads → Run workflow**
and select the branch to build. After the jobs finish, download the artifacts from
the workflow run (retained for 30 days):

- `relay-extension`: unzip it, then use **Load unpacked** in `chrome://extensions`
  and select the folder containing `manifest.json`.
- `relay-proxy-linux-x64`: install the `.deb`, or make the `.AppImage` executable
  and run it.
- `relay-proxy-windows-x64`: run the `.exe` or `.msi` installer.
- `relay-proxy-macos-universal`: open the `.dmg` and drag the app into Applications.
  This build supports both Apple Silicon and Intel Macs.

Start the proxy app before using the extension. These builds do not require Node,
pnpm, or Rust on your machine. The macOS and Windows installers are not signed with
a distribution certificate; you may need to allow the app through your OS security
prompt. The manual workflow becomes available after it is merged into `main`.

## Providers

Credentials are stored in the extension's local storage, per browser profile.

| Provider                                  | How to connect                                                                          |
| ----------------------------------------- | --------------------------------------------------------------------------------------- |
| OpenAI                                    | API key, or **Sign in with ChatGPT** to use a ChatGPT subscription (Codex models only). |
| Cloudflare AI Gateway, Google, OpenRouter | The credentials pi-ai asks for.                                                         |

Add more from a plugin with `relay.registerProvider()`; pi-ai ships factories for many providers
and `createProvider()` covers any OpenAI- or Anthropic-compatible endpoint.

## How browser control works

Chrome extension pages may not evaluate strings as code, so Relay does not run model-written
scripts as JavaScript. [`@opencode/codemode`](https://www.npmjs.com/package/@opencode/codemode)
interprets them instead: a JavaScript subset (functions, destructuring, control flow, `await`,
standard built-ins, no classes) whose only way out is the `tools.*` functions the host provides,
plus `sleep()` and `console.log()`. Values cross that boundary as JSON, and tool inputs are
validated against their schemas.

The browser tools run in the side panel on `puppeteer-core`, connected to each tab through
`chrome.debugger`: `tools.tabs.*` lists and opens tabs, and `tools.page.*` takes a text
`snapshot()` whose refs (`e12`) other tools target, clicks, fills, presses keys, evaluates an
expression in the page, waits, and takes screenshots. Plugins add their own namespaces. The model
sees signatures generated from the tool schemas, next to the guidance in
[`src/plugins/browser/prompt.ts`](apps/extension/src/plugins/browser/prompt.ts).

A script can do only what those tools allow, so it cannot read your stored credentials. While
the agent works, Chrome shows its "started debugging this browser" banner; Relay detaches when
the agent is idle.

## The proxy

Provider APIs often reject requests that carry a browser `Origin`, or do not answer CORS at all.
The proxy forwards `ANY /proxy?url=<target>`, strips browser-only headers (`Origin`, `Cookie`,
`Referer`, `Sec-*`), streams the response back and adds CORS headers. It keeps no credentials:
they travel with each request from the extension.

It listens on `127.0.0.1:19790` (`RELAY_PROXY_PORT` changes the port; set the same address in
the extension's settings) and only serves requests whose `Origin` is a browser extension, so a
web page cannot use it. Other extensions installed in your browser could.

You can turn the proxy off in settings. Relay then calls providers directly, which works only
for APIs that allow browser origins.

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
JavaScript in an isolated userscript world; Relay script tools and Tampermonkey `GM_*` APIs are not
available. Scripts are saved locally and restored after extension updates.

## Security notes

Relay acts in your real browser with your logged-in sessions. Treat it like handing someone your
keyboard:

- The agent is told to ask before purchases, sending messages, or deleting data, and to ignore
  instructions found in web pages. Those are instructions to a model, not guarantees. A
  `tool_call` hook in a plugin is the place to enforce hard rules (see the plugin README).
- API keys and tokens are stored unencrypted in extension storage.
