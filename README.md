# Relay

An AI agent in your browser's sidebar, built to be extended. Relay follows the design of
[pi](https://pi.dev): a small core, and everything else as plugins.

- **Code mode.** The agent works mainly through one tool, `codemode`. It writes scripts that call
  plugin tools, such as the browser's `tools.page_click(...)` and `tools.tabs_open(...)`, so one
  call can chain many actions instead of one model turn per click.
- **The agent runs in the side panel**, on pi's `pi-durable` and `pi-ai` packages. Conversations
  are stored in SQLite in the extension's private file system, and a run the side panel closed
  during continues when it reopens. Relay runs in one side panel at a time.
- **An optional desktop app (Tauri) can proxy model requests** for providers that block browser
  requests, and shows which browsers are connected. The supported providers do not need it.
- **Plugins** add tools, system prompt text, a settings page, and handlers for when a message is
  sent and when the agent finishes, plus background work in the service worker. Browser control
  and userscripts are plugins too; the core is the durable agent with its code mode, model
  providers, settings and the chat view.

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
pnpm proxy        # optional: runs the Relay Proxy app (tauri dev)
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

The proxy app is optional (see [The proxy](#the-proxy)). These builds do not require Node,
pnpm, or Rust on your machine. The macOS and Windows installers are not signed with
a distribution certificate; you may need to allow the app through your OS security
prompt. The manual workflow becomes available after it is merged into `main`.

## Providers

Credentials are stored in the extension's local storage, per browser profile.

| Provider   | How to connect                                                                          |
| ---------- | --------------------------------------------------------------------------------------- |
| OpenAI     | API key, or **Sign in with ChatGPT** to use a ChatGPT subscription (Codex models only). |
| OpenRouter | API key.                                                                                |

Relay calls both directly from the side panel; neither needs the proxy.

Providers are part of the core, not plugins: Relay registers pi-ai's factories for the ones it
supports.

## How browser control works

Chrome extension pages may not evaluate strings as code, so Relay does not run model-written
scripts with `eval`. pi-durable's code mode runs them in QuickJS compiled to WebAssembly instead,
whose only way out is the `tools.*` functions the host provides, plus `text()`, `image()` and
`console.log()` to report back. Values cross that boundary as JSON, and tool inputs are validated
against their schemas.

The browser tools run in the side panel on `puppeteer-core`, connected to each tab through
`chrome.debugger`: `tools.tabs_*` lists and opens tabs, and `tools.page_*` takes a text
`page_snapshot()` whose refs (`e12`) other tools target, clicks, fills, presses keys, evaluates an
expression in the page, waits, and takes screenshots. The model sees signatures generated from
the tool schemas, next to the guidance in [`src/plugins/browser/prompt.ts`](apps/extension/src/plugins/browser/prompt.ts).

A script can do only what those tools allow, so it cannot read your stored credentials. While
the agent works, Chrome shows its "started debugging this browser" banner; Relay detaches when
the agent is idle.

## Userscripts

Ask Relay to change a site for good ("always hide the sidebar on example.com") and the
userscripts plugin saves a script that Chrome runs on every matching page load, Tampermonkey-style,
even with the side panel closed. Scripts run in Chrome's isolated `USER_SCRIPT` world, not with
Relay's own access, and only on HTTP(S) sites.

In settings, the settings button next to the Userscripts plugin opens a page listing every saved
script, where it runs and whether it is running, and lets you edit, disable or delete it. A script runs only once you allow its site there; Relay asks
for no site access at install. Chrome also requires **Allow User Scripts** to be on in Relay's
details on `chrome://extensions`. Until both are done the agent can still save scripts, and tells
you they are not running yet.

## The proxy

Off by default. Some provider APIs reject requests that carry a browser `Origin`, or do not answer
CORS at all; the supported providers do neither. For those that do, the proxy forwards `ANY /proxy?url=<target>`, strips browser-only headers (`Origin`, `Cookie`,
`Referer`, `Sec-*`), streams the response back and adds CORS headers. It keeps no credentials:
they travel with each request from the extension.

It listens on `127.0.0.1:19790` (`RELAY_PROXY_PORT` changes the port; set the same address in
the extension's settings) and only serves requests whose `Origin` is a browser extension, so a
web page cannot use it. Other extensions installed in your browser could.

Turn it on in settings to route every provider request through it.

## Security notes

Relay acts in your real browser with your logged-in sessions. Treat it like handing someone your
keyboard:

- The agent is told to ask before purchases, sending messages, or deleting data, and to ignore
  instructions found in web pages. Those are instructions to a model, not guarantees; a hard
  rule belongs in the tool itself, which can throw instead of acting.
- API keys and tokens are stored unencrypted in extension storage.
- Saved userscripts run on every matching page load until disabled, with the same access to the
  page as the page's own scripts.
