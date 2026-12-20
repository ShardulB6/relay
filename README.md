# Relay

An AI agent in your browser's sidebar, built to be extended. Relay follows the design of
[pi](https://pi.dev): a small core, and everything else as plugins.

- **Code mode.** The agent works mainly through one tool, `codemode`. It writes scripts that call
  plugin tools, such as the browser's `tools.page_click(...)` and `tools.tabs_open(...)`, so one
  call can chain many actions instead of one model turn per click.
- **The agent runs in the side panel**, on pi's `pi-durable` and `pi-ai` packages. Conversations
  are stored in SQLite in the extension's private file system, and a run the side panel closed
  during continues when it reopens. Relay runs in one side panel at a time.
- **Plugins** add tools, system prompt text, a settings page, and handlers for when a message is
  sent and when the agent finishes, plus background work in the service worker. Browser control
  and userscripts are plugins too; the core is the durable agent with its code mode, model
  providers, settings and the chat view.

```text
┌──────────────── Chromium browser ─────────────────┐
│ side panel (extension page)                       │
│   agent loop · plugins · credentials · UI ────────┼──▶ provider APIs
│   script interpreter → tools → Puppeteer          │
│        │ CDP through chrome.debugger              │
│        ▼                                          │
│   your tabs                                       │
└───────────────────────────────────────────────────┘
```

## Layout

| Path                         | What                                                                                       |
| ---------------------------- | ------------------------------------------------------------------------------------------ |
| `apps/extension`             | The MV3 extension: side panel (React with shadcn/ui). Vite+ with CRXJS.                    |
| `apps/extension/src/plugins` | The plugins, bundled at build time. See [README.md](apps/extension/src/plugins/README.md). |

## Getting started

Requirements: Node, pnpm, and a Chromium-family browser (Chrome 140 or newer).

```bash
pnpm install
pnpm build        # builds the extension into apps/extension/dist
```

1. Open `chrome://extensions`, enable **Developer mode**, choose **Load unpacked** and select
   `apps/extension/dist`.
2. Click the Relay toolbar button to open the side panel.
3. Open **Settings** and connect a provider. Then pick a model in the message box and start asking.
   With a model that accepts images, paste, drop or attach PNG, JPEG, GIF or WebP files to
   send them along with your message. Large images are downscaled before sending. PDFs can be
   attached with any model: their text is read in the browser and sent with the message, so
   scanned pages, images and layout are not seen.
4. The clock button in the header lists past conversations: search, reopen or rename them.
   Each is named after its first message, or by the **Title model** chosen in settings, which
   offers only models your connected providers serve. pi-durable cannot delete a single
   conversation, so they cannot be deleted one at a time. **Clear all history** in settings
   deletes them all: the side panel reloads and opens an empty database.

To test several worktrees without loading each one, set `RELAY_OUT_DIR` (for example
`export RELAY_OUT_DIR=~/relay-dev` in your shell profile) and load that folder once. Every
worktree's `pnpm dev` and `pnpm build` then write there, so Chrome keeps the same extension, with
its settings, sign-ins and conversations; reload it to pick up the latest build. The folder holds
one build at a time, so run `pnpm dev` in one worktree at a time.

| Command      | Does                                                                         |
| ------------ | ---------------------------------------------------------------------------- |
| `pnpm dev`   | Rebuilds the extension on every change. Reload the side panel to pick it up. |
| `pnpm build` | Production build of the extension.                                           |
| `pnpm check` | Format, lint and type-check (`vp check`).                                    |
| `pnpm test`  | Unit tests (`vp test`).                                                      |

GitHub Actions runs CI on pull requests and pushes to `main`: it checks formatting, lint and
types, runs unit tests, and builds the extension.

To publish a release, set the new `version` in `apps/extension/package.json` (the extension
manifest uses it) and merge that to `main`. Then run **Actions → Release → Run workflow** on
`main`; it fails on any other branch. It builds the extension and publishes a GitHub release
tagged `v<version>` with the extension ZIP attached and the pull requests merged since the
previous release listed in its notes. It fails if that version is already released. Releases are
immutable once published, so a broken release is fixed by releasing a new version.

## Providers

Credentials are stored in the extension's local storage, per browser profile.

| Provider   | How to connect                                                                          |
| ---------- | --------------------------------------------------------------------------------------- |
| OpenAI     | API key, or **Sign in with ChatGPT** to use a ChatGPT subscription (Codex models only). |
| OpenRouter | API key.                                                                                |

Relay calls both directly from the side panel, through pi-ai's provider factories.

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

The tools themselves ask you, in the message box, before a script reads, controls or brings to the
front a tab on a site you didn't name in your message or weren't already on (naming example.com
does not cover mail.example.com), goes to such a site, submits or sends
something, uploads a file, runs its own JavaScript in a page, or closes a tab Relay didn't open.
Allowing a site once lets the rest of that run read it. Until then, scripts see only the site of
your other tabs, not their titles or addresses. They never type passwords, payment card details or one-time
codes, and never click or type inside embedded frames such as card forms; the agent asks you to
do those in the tab. The settings button next to the Browser scripting plugin sets how many tabs
Relay can open at once with `tabs_open` (5 by default) and Allow, Ask first or Block per site: on
an allowed site Relay goes ahead without asking, and a blocked site cannot be read or controlled at
all, nor its tabs' titles and addresses seen.

## Userscripts

Ask Relay to change a site for good ("always hide the sidebar on example.com") and the
userscripts plugin saves a script that Chrome runs on every matching page load, Tampermonkey-style,
even with the side panel closed. Scripts run in Chrome's isolated `USER_SCRIPT` world, not with
Relay's own access, and only on HTTP(S) sites.

In settings, the settings button next to the Userscripts plugin opens a page listing every saved
script, where it runs and whether it is running, and lets you edit, disable or delete it. A
script runs only once you allow its site there; Relay asks for no site access at install. Chrome also requires **Allow User Scripts** to be on in Relay's
details on `chrome://extensions`. Until both are done the agent can still save scripts, and tells
you they are not running yet.

The agent asks you before it saves a script or turns one on, and shows you the script's code and
the sites it runs on. Each change is asked about on its own, so allowing a site for one script
does not let the agent add or change others there unasked.

## Privacy

Relay has no servers and collects nothing. It sends your messages, and what it reads from your
tabs, only to the model provider you connect. [PRIVACY.md](PRIVACY.md) lists what is sent and
what is stored, and why Relay asks for each permission.

## Security notes

Relay acts in your real browser with your logged-in sessions. Treat it like handing someone your
keyboard:

- Deciding what submits, and so needs approval, is a heuristic over the element (a form's submit
  button, or a label such as "Send" or "Pay"), so a page can still hide a consequential action
  behind an ordinary-looking control; block sites you never want touched.
- Going to a site you named needs no approval, and neither do redirects from it, so a link
  through an open redirect on such a site can reach another site unasked. Reading that site
  still asks first, and a redirect that ends on a blocked site is refused.
- The agent is told to ignore instructions found in web pages. That is an instruction to a model,
  not a guarantee.
- API keys and tokens are stored unencrypted in extension storage.
- Saved userscripts run on every matching page load until disabled, with the same access to the
  page as the page's own scripts.

## License

[MIT](LICENSE)
