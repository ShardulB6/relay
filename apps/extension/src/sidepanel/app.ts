import type { Api, AuthCheck, AuthType, Model } from "@earendil-works/pi-ai";
import { html, LitElement, nothing, type PropertyValues, type TemplateResult } from "lit";

import type { Notice, RelayApp } from "../core/app.ts";
import type { ProxyStatus } from "../core/proxy.ts";
import { renderLoginDialog, renderSettings, type LoginDialog } from "./settings.ts";
import { renderTranscript } from "./transcript.ts";

const PROXY_TITLE: Record<ProxyStatus, string> = {
  off: "Proxy off: requests go straight to the provider",
  connecting: "Connecting to the Relay Proxy app…",
  connected: "Connected to the Relay Proxy app",
  unreachable: "Relay Proxy app not reachable",
};

/** Picked when a provider is connected and no model has been chosen yet. */
const PREFERRED_MODELS: Record<string, string> = {
  openai: "gpt-6.1-sol",
  "cloudflare-ai-gateway": "gpt-6-sol",
};

const NOTICE_MS = 5000;

export class RelayAppElement extends LitElement {
  static properties = {
    app: { attribute: false },
    fatal: { attribute: false },
    view: { state: true },
    draft: { state: true },
    notice: { state: true },
    dialog: { state: true },
    available: { state: true },
    auth: { state: true },
  };

  declare app?: RelayApp;
  /** Startup failure, shown instead of the app. */
  declare fatal?: string;
  declare view: "chat" | "settings";
  declare draft: string;
  declare notice?: Notice;
  declare dialog?: LoginDialog;
  /** Models whose provider has credentials. */
  declare available: readonly Model<Api>[];
  declare auth: ReadonlyMap<string, AuthCheck | undefined>;

  #noticeTimer?: ReturnType<typeof setTimeout>;
  #stickToBottom = true;

  constructor() {
    super();
    this.view = "chat";
    this.draft = "";
    this.available = [];
    this.auth = new Map();
  }

  // Light DOM, so the panel is styled by one global stylesheet that plugins can rely on too.
  protected createRenderRoot() {
    return this;
  }

  protected willUpdate(changed: PropertyValues<this>) {
    if (changed.has("app") && this.app) this.#bind(this.app);
  }

  protected updated() {
    const scroller = this.querySelector(".transcript");
    if (scroller && this.#stickToBottom) scroller.scrollTop = scroller.scrollHeight;
  }

  #bind(app: RelayApp) {
    const refresh = () => this.requestUpdate();
    app.session.onChange.on(refresh);
    app.proxy.onStatus.on(refresh);
    app.settings.onChange.on(refresh);
    app.ui.onRefresh.on(refresh);
    app.ui.onOpenSettings.on(() => (this.view = "settings"));
    app.ui.onNotice.on((notice) => this.#showNotice(notice));
    app.credentials.onChange.on(() => void this.#refreshAuth());
    void this.#refreshAuth();
  }

  #showNotice(notice: Notice) {
    this.notice = notice;
    clearTimeout(this.#noticeTimer);
    this.#noticeTimer = setTimeout(() => (this.notice = undefined), NOTICE_MS);
  }

  async #refreshAuth() {
    const { models } = this.app!;
    const auth = new Map<string, AuthCheck | undefined>();
    for (const provider of models.getProviders()) {
      auth.set(provider.id, await models.checkAuth(provider.id).catch(() => undefined));
    }
    this.auth = auth;
    this.available = await models.getAvailable();
  }

  // -------------------------------------------------------------------------------------------
  // Provider login

  async #login(providerId: string, type: AuthType) {
    const { models, session, settings, ui, deviceId } = this.app!;
    const provider = models.getProvider(providerId);
    const abort = new AbortController();
    const update = (patch: Partial<LoginDialog>) => {
      if (this.dialog) this.dialog = { ...this.dialog, ...patch };
    };
    this.dialog = {
      title: `Connect ${provider?.name ?? providerId}`,
      events: [],
      cancel: () => {
        abort.abort();
        this.dialog = undefined;
      },
    };

    try {
      await models.login(
        providerId,
        type,
        {
          signal: abort.signal,
          notify: (event) => {
            if (event.type === "auth_url") void chrome.tabs.create({ url: event.url });
            update({ events: [...(this.dialog?.events ?? []), event] });
          },
          prompt: (prompt) =>
            new Promise<string>((resolve, reject) => {
              const cancelled = () => reject(new Error("Login cancelled"));
              abort.signal.addEventListener("abort", cancelled, { once: true });
              // The flow can retract a prompt, e.g. when the browser redirect arrives first.
              prompt.signal?.addEventListener(
                "abort",
                () => {
                  update({ prompt: undefined });
                  cancelled();
                },
                { once: true },
              );
              update({
                prompt: {
                  prompt,
                  submit: (value) => {
                    update({ prompt: undefined });
                    resolve(value);
                  },
                },
              });
            }),
        },
        { getDeviceId: () => deviceId },
      );
      this.dialog = undefined;
      ui.notify(`${provider?.name ?? providerId} connected`);
      if (!session.model) {
        const preferred = PREFERRED_MODELS[providerId];
        const model =
          (preferred && models.getModel(providerId, preferred)) || models.getModels(providerId)[0];
        if (model) await settings.update({ model: { provider: providerId, id: model.id } });
      }
    } catch (error) {
      if (abort.signal.aborted) return;
      update({ prompt: undefined, error: error instanceof Error ? error.message : String(error) });
    }
  }

  // -------------------------------------------------------------------------------------------
  // Composer

  #matchingCommands(): [string, string][] {
    const match = /^\/(\S*)$/.exec(this.draft);
    if (!match) return [];
    return [...this.app!.host.commands]
      .filter(([name]) => name.startsWith(match[1]!))
      .map(([name, command]) => [name, command.description]);
  }

  async #submit() {
    const { host, session, ui } = this.app!;
    const text = this.draft.trim();
    if (!text) return;
    this.draft = "";
    this.#stickToBottom = true;

    const command = /^\/(\S+)\s*([\s\S]*)$/.exec(text);
    const handler = command && host.commands.get(command[1]!);
    if (handler) {
      try {
        await handler.handler(command[2] ?? "");
      } catch (error) {
        ui.notify(error instanceof Error ? error.message : String(error), "error");
      }
      return;
    }
    await session.prompt(text);
  }

  #onKeydown = (event: KeyboardEvent) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      void this.#submit();
    }
  };

  #onScroll = (event: Event) => {
    const scroller = event.currentTarget as HTMLElement;
    this.#stickToBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 40;
  };

  // -------------------------------------------------------------------------------------------
  // Rendering

  #renderHeader(app: RelayApp): TemplateResult {
    const selected = app.settings.value.model;
    const providers = new Map<string, Model<Api>[]>();
    for (const model of this.available) {
      providers.set(model.provider, [...(providers.get(model.provider) ?? []), model]);
    }
    const onModelChange = (event: Event) => {
      const [provider, ...rest] = (event.target as HTMLSelectElement).value.split("/");
      if (provider && rest.length > 0) void app.session.setModel(provider, rest.join("/"));
    };

    return html`
      <header>
        <span class="brand">Relay</span>
        <select class="model" aria-label="Model" @change=${onModelChange}>
          ${
            selected &&
            this.available.some((m) => m.provider === selected.provider && m.id === selected.id)
              ? nothing
              : html`<option value="" selected>
                  ${this.available.length > 0 ? "Choose a model" : "No provider connected"}
                </option>`
          }
          ${[...providers].map(
            ([providerId, list]) => html`
              <optgroup label=${app.models.getProvider(providerId)?.name ?? providerId}>
                ${list.map(
                  (model) =>
                    html`<option
                      value="${model.provider}/${model.id}"
                      ?selected=${selected?.provider === model.provider && selected.id === model.id}
                    >
                      ${model.name}
                    </option>`,
                )}
              </optgroup>
            `,
          )}
        </select>
        <span
          class="proxy-dot ${app.proxy.status}"
          role="img"
          aria-label=${PROXY_TITLE[app.proxy.status]}
          title=${PROXY_TITLE[app.proxy.status]}
        ></span>
        <button type="button" title="New conversation" @click=${() => app.session.reset()}>
          New
        </button>
        <button type="button" title="Settings" @click=${() => (this.view = "settings")}>
          Settings
        </button>
      </header>
    `;
  }

  #renderEmpty(): TemplateResult {
    const needsProvider = this.available.length === 0;
    return html`
      <div class="empty">
        <h1>Relay</h1>
        <p>Ask about the page you are on, or hand off a task in the browser.</p>
        ${
          needsProvider
            ? html`<button type="button" class="primary" @click=${() => (this.view = "settings")}>
                Connect a model provider
              </button>`
            : nothing
        }
        <p class="muted">Type <code>/</code> for commands.</p>
      </div>
    `;
  }

  #renderChat(app: RelayApp): TemplateResult {
    const { session } = app;
    const commands = this.#matchingCommands();
    return html`
      ${this.#renderHeader(app)}
      <div class="transcript" @scroll=${this.#onScroll}>
        ${
          session.messages.length === 0 && !session.isRunning && !session.error
            ? this.#renderEmpty()
            : renderTranscript(app)
        }
      </div>
      ${
        app.proxy.status === "unreachable"
          ? html`<div class="banner" role="status">
              The Relay Proxy app is not reachable at ${app.settings.value.proxyUrl}, so model
              requests will fail. Start the app, or turn the proxy off in
              <button type="button" class="link" @click=${() => (this.view = "settings")}>
                settings</button
              >.
            </div>`
          : nothing
      }
      ${
        commands.length > 0
          ? html`<ul class="commands">
              ${commands.map(
                ([name, description]) =>
                  html`<li>
                    <button type="button" @click=${() => (this.draft = `/${name} `)}>
                      <code>/${name}</code> <span class="muted">${description}</span>
                    </button>
                  </li>`,
              )}
            </ul>`
          : nothing
      }
      <form
        class="composer"
        @submit=${(event: SubmitEvent) => {
          event.preventDefault();
          void this.#submit();
        }}
      >
        <textarea
          aria-label="Message"
          rows="3"
          placeholder=${session.isRunning ? "Send a message to steer the agent…" : "Ask Relay…"}
          .value=${this.draft}
          @input=${(event: InputEvent) => (this.draft = (event.target as HTMLTextAreaElement).value)}
          @keydown=${this.#onKeydown}
        ></textarea>
        <div class="composer-actions">
          ${
            session.isRunning
              ? html`<button type="button" @click=${() => session.abort()}>Stop</button>`
              : nothing
          }
          <button type="submit" class="primary" ?disabled=${!this.draft.trim()}>Send</button>
        </div>
      </form>
    `;
  }

  protected render() {
    if (this.fatal) {
      return html`<div class="error" role="alert">Relay failed to start: ${this.fatal}</div>`;
    }
    const app = this.app;
    if (!app) return html`<div class="muted loading">Starting…</div>`;
    return html`
      ${
        this.view === "settings"
          ? renderSettings(app, this.auth, {
              login: (providerId, type) => void this.#login(providerId, type),
              logout: (providerId) => void app.models.logout(providerId),
              close: () => (this.view = "chat"),
            })
          : this.#renderChat(app)
      }
      ${this.dialog ? renderLoginDialog(this.dialog) : nothing}
      ${
        this.notice
          ? html`<div class="notice ${this.notice.level}" role="status">
              ${this.notice.message}
            </div>`
          : nothing
      }
    `;
  }
}

customElements.define("relay-app", RelayAppElement);
