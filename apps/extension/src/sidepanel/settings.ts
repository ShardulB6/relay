import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { AuthCheck, AuthEvent, AuthPrompt, AuthType } from "@earendil-works/pi-ai";
import { html, nothing, type TemplateResult } from "lit";

import type { RelayApp } from "../core/app.ts";
import type { ProxyStatus } from "../core/proxy.ts";

const THINKING_LEVELS: ThinkingLevel[] = ["off", "minimal", "low", "medium", "high", "xhigh"];

const PROXY_STATUS_TEXT: Record<ProxyStatus, string> = {
  off: "Off. Requests go straight to the provider.",
  connecting: "Connecting…",
  connected: "Connected to the Relay Proxy app.",
  unreachable: "Not reachable. Start the Relay Proxy app.",
};

/** A provider login in progress, shown as a dialog. */
export interface LoginDialog {
  title: string;
  events: AuthEvent[];
  prompt?: { prompt: AuthPrompt; submit: (value: string) => void };
  error?: string;
  cancel: () => void;
}

export interface SettingsActions {
  login: (providerId: string, type: AuthType) => void;
  logout: (providerId: string) => void;
  close: () => void;
}

function renderEvent(event: AuthEvent): TemplateResult {
  switch (event.type) {
    case "auth_url":
      return html`<p>
        ${event.instructions ?? "Continue in the browser."}
        <a href=${event.url} target="_blank" rel="noopener noreferrer">Open the sign-in page</a>
      </p>`;
    case "device_code":
      return html`<p>
        Enter code <code>${event.userCode}</code> at
        <a href=${event.verificationUri} target="_blank" rel="noopener noreferrer"
          >${event.verificationUri}</a
        >
      </p>`;
    case "info":
      return html`<p>
        ${event.message}
        ${event.links?.map(
          (link) =>
            html` <a href=${link.url} target="_blank" rel="noopener noreferrer"
              >${link.label ?? link.url}</a
            >`,
        )}
      </p>`;
    case "progress":
      return html`<p class="muted">${event.message}</p>`;
  }
}

function renderPrompt(prompt: AuthPrompt, submit: (value: string) => void): TemplateResult {
  if (prompt.type === "select") {
    return html`
      <p>${prompt.message}</p>
      <div class="choices">
        ${prompt.options.map(
          (option) =>
            html`<button type="button" @click=${() => submit(option.id)}>
              ${option.label}
              ${option.description ? html`<small>${option.description}</small>` : nothing}
            </button>`,
        )}
      </div>
    `;
  }
  const onSubmit = (event: SubmitEvent) => {
    event.preventDefault();
    const input = (event.currentTarget as HTMLFormElement).elements.namedItem("value");
    submit((input as HTMLInputElement).value);
  };
  return html`
    <form @submit=${onSubmit}>
      <label>
        ${prompt.message}
        <input
          name="value"
          type=${prompt.type === "secret" ? "password" : "text"}
          placeholder=${prompt.placeholder ?? ""}
          autocomplete="off"
          spellcheck="false"
          required
        />
      </label>
      <button type="submit" class="primary">Continue</button>
    </form>
  `;
}

export function renderLoginDialog(dialog: LoginDialog): TemplateResult {
  return html`
    <div class="overlay">
      <div class="dialog" role="dialog" aria-modal="true" aria-label=${dialog.title}>
        <h2>${dialog.title}</h2>
        ${dialog.events.map(renderEvent)}
        ${dialog.prompt ? renderPrompt(dialog.prompt.prompt, dialog.prompt.submit) : nothing}
        ${dialog.error ? html`<div class="error" role="alert">${dialog.error}</div>` : nothing}
        <button type="button" @click=${dialog.cancel}>${dialog.error ? "Close" : "Cancel"}</button>
      </div>
    </div>
  `;
}

export function renderSettings(
  app: RelayApp,
  auth: ReadonlyMap<string, AuthCheck | undefined>,
  actions: SettingsActions,
): TemplateResult {
  const { settings, proxy, models, host } = app;
  const value = settings.value;

  const togglePlugin = (id: string, enabled: boolean) => {
    const disabled = new Set(value.disabledPlugins);
    if (enabled) disabled.delete(id);
    else disabled.add(id);
    void settings.update({ disabledPlugins: [...disabled] });
  };

  return html`
    <div class="settings">
      <div class="settings-head">
        <h1>Settings</h1>
        <button type="button" @click=${actions.close}>Done</button>
      </div>

      <section>
        <h2>Proxy</h2>
        <label class="row">
          <input
            type="checkbox"
            .checked=${value.useProxy}
            @change=${(event: Event) =>
              settings.update({ useProxy: (event.target as HTMLInputElement).checked })}
          />
          Send provider requests through the Relay Proxy app
        </label>
        <label>
          Proxy address
          <input
            type="url"
            .value=${value.proxyUrl}
            ?disabled=${!value.useProxy}
            @change=${(event: Event) =>
              settings.update({
                proxyUrl: (event.target as HTMLInputElement).value.trim().replace(/\/+$/, ""),
              })}
          />
        </label>
        <p class="muted">${PROXY_STATUS_TEXT[proxy.status]}</p>
      </section>

      <section>
        <h2>Providers</h2>
        <p class="muted">Credentials are stored in this browser's extension storage.</p>
        ${models.getProviders().map((provider) => {
          const check = auth.get(provider.id);
          return html`
            <div class="provider">
              <div>
                <strong>${provider.name}</strong>
                <span class="muted">
                  ${
                    check
                      ? `Connected (${check.type === "oauth" ? "signed in" : "API key"})`
                      : "Not connected"
                  }
                </span>
              </div>
              <div class="provider-actions">
                ${
                  provider.auth.apiKey?.login
                    ? html`<button
                        type="button"
                        @click=${() => actions.login(provider.id, "api_key")}
                      >
                        ${check?.type === "api_key" ? "Change API key" : "Use API key"}
                      </button>`
                    : nothing
                }
                ${
                  provider.auth.oauth
                    ? html`<button
                        type="button"
                        @click=${() => actions.login(provider.id, "oauth")}
                      >
                        ${provider.auth.oauth.loginLabel ?? "Sign in"}
                      </button>`
                    : nothing
                }
                ${
                  check
                    ? html`<button type="button" @click=${() => actions.logout(provider.id)}>
                        Disconnect
                      </button>`
                    : nothing
                }
              </div>
            </div>
          `;
        })}
      </section>

      <section>
        <h2>Reasoning</h2>
        <label>
          Thinking level for models that support it
          <select
            @change=${(event: Event) =>
              settings.update({
                thinkingLevel: (event.target as HTMLSelectElement).value as ThinkingLevel,
              })}
          >
            ${THINKING_LEVELS.map(
              (level) =>
                html`<option value=${level} ?selected=${level === value.thinkingLevel}>
                  ${level}
                </option>`,
            )}
          </select>
        </label>
      </section>

      <section>
        <h2>Plugins</h2>
        ${host.plugins.map(
          ({ plugin, error }) => html`
            <label class="row plugin">
              <input
                type="checkbox"
                .checked=${!value.disabledPlugins.includes(plugin.id)}
                @change=${(event: Event) =>
                  togglePlugin(plugin.id, (event.target as HTMLInputElement).checked)}
              />
              <span>
                <strong>${plugin.name}</strong>
                ${plugin.description ? html`<span class="muted">${plugin.description}</span>` : nothing}
                ${error ? html`<span class="error">Failed to load: ${error}</span>` : nothing}
              </span>
            </label>
          `,
        )}
        <p class="muted">
          Plugin changes apply after a reload.
          <button type="button" @click=${() => location.reload()}>Reload now</button>
        </p>
      </section>

      ${host.settingsSections.map(
        (section) => html`
          <section>
            <h2>${section.title}</h2>
            ${section.render()}
          </section>
        `,
      )}
    </div>
  `;
}
