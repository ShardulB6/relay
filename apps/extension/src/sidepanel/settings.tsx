import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { AuthCheck, AuthEvent, AuthPrompt, AuthType } from "@earendil-works/pi-ai";
import { useAtomValue, useSetAtom } from "jotai";
import type { ReactNode, SubmitEvent } from "react";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@/components/ui/item";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";

import type { RelayApp } from "../core/app.ts";
import { settingsAtom, updateSettingsAtom } from "../core/settings.ts";

const THINKING_LEVELS: ThinkingLevel[] = ["off", "minimal", "low", "medium", "high", "xhigh"];

/** A provider login in progress, shown as a dialog. */
export interface LoginDialogState {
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

function ExternalLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="wrap-anywhere underline underline-offset-3"
    >
      {children}
    </a>
  );
}

function AuthEventView({ event }: { event: AuthEvent }) {
  switch (event.type) {
    case "auth_url":
      return (
        <p>
          {event.instructions ?? "Continue in the browser."}{" "}
          <ExternalLink href={event.url}>Open the sign-in page</ExternalLink>
        </p>
      );
    case "device_code":
      return (
        <p>
          Enter code <code className="font-mono">{event.userCode}</code> at{" "}
          <ExternalLink href={event.verificationUri}>{event.verificationUri}</ExternalLink>
        </p>
      );
    case "info":
      return (
        <p>
          {event.message}
          {event.links?.map((link) => (
            <span key={link.url}>
              {" "}
              <ExternalLink href={link.url}>{link.label ?? link.url}</ExternalLink>
            </span>
          ))}
        </p>
      );
    case "progress":
      return <p className="text-muted-foreground">{event.message}</p>;
  }
}

function AuthPromptView({
  prompt,
  submit,
}: {
  prompt: AuthPrompt;
  submit: (value: string) => void;
}) {
  if (prompt.type === "select") {
    return (
      <div className="flex flex-col gap-2">
        <p>{prompt.message}</p>
        <ItemGroup>
          {prompt.options.map((option) => (
            <Item
              key={option.id}
              variant="outline"
              size="xs"
              render={<button type="button" onClick={() => submit(option.id)} />}
              className="cursor-pointer text-left hover:bg-muted"
            >
              <ItemContent>
                <ItemTitle>{option.label}</ItemTitle>
                {option.description ? (
                  <ItemDescription>{option.description}</ItemDescription>
                ) : null}
              </ItemContent>
            </Item>
          ))}
        </ItemGroup>
      </div>
    );
  }
  const onSubmit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const input = event.currentTarget.elements.namedItem("value");
    submit((input as HTMLInputElement).value);
  };
  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-3">
      <Field>
        <FieldLabel htmlFor="auth-prompt" className="wrap-anywhere">
          {prompt.message}
        </FieldLabel>
        <Input
          id="auth-prompt"
          name="value"
          type={prompt.type === "secret" ? "password" : "text"}
          placeholder={prompt.placeholder ?? ""}
          autoComplete="off"
          spellCheck={false}
          required
        />
      </Field>
      <Button type="submit">Continue</Button>
    </form>
  );
}

export function LoginDialog({ dialog }: { dialog: LoginDialogState | undefined }) {
  return (
    <Dialog open={dialog !== undefined} onOpenChange={(open) => !open && dialog?.cancel()}>
      {dialog ? (
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>{dialog.title}</DialogTitle>
            <DialogDescription className="sr-only">
              Follow the steps to connect this provider.
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-3 wrap-anywhere">
            {dialog.events.map((event, index) => (
              <AuthEventView key={index} event={event} />
            ))}
            {dialog.prompt ? (
              // A new prompt is a new form; do not carry the previous answer over.
              <AuthPromptView
                key={dialog.prompt.prompt.message}
                prompt={dialog.prompt.prompt}
                submit={dialog.prompt.submit}
              />
            ) : null}
            {dialog.error ? (
              <Alert variant="destructive">
                <AlertDescription>{dialog.error}</AlertDescription>
              </Alert>
            ) : null}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={dialog.cancel}>
              {dialog.error ? "Close" : "Cancel"}
            </Button>
          </DialogFooter>
        </DialogContent>
      ) : null}
    </Dialog>
  );
}

export function SettingsView({
  app,
  auth,
  actions,
}: {
  app: RelayApp;
  auth: ReadonlyMap<string, AuthCheck | undefined>;
  actions: SettingsActions;
}) {
  const { models, host } = app;
  const value = useAtomValue(settingsAtom);
  const updateSettings = useSetAtom(updateSettingsAtom);

  const togglePlugin = (id: string, enabled: boolean) => {
    const disabled = new Set(value.disabledPlugins);
    if (enabled) disabled.delete(id);
    else disabled.add(id);
    void updateSettings({ disabledPlugins: [...disabled] });
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex items-center justify-between gap-2 border-b p-2 pl-3">
        <h1 className="font-heading text-base font-medium">Settings</h1>
        <Button variant="outline" size="sm" onClick={actions.close}>
          Done
        </Button>
      </header>

      <div className="flex min-h-0 flex-1 flex-col gap-8 overflow-y-auto p-3">
        <FieldSet>
          <FieldLegend>Proxy</FieldLegend>
          <FieldDescription>
            Your Relay proxy worker. Leave the address empty to call providers directly, which works
            only for APIs that allow browser requests.
          </FieldDescription>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="proxy-url">Address</FieldLabel>
              <Input
                id="proxy-url"
                type="url"
                placeholder="https://relay-proxy.example.workers.dev"
                // Uncontrolled: saved when the field is left, not on each key.
                key={value.proxyUrl}
                defaultValue={value.proxyUrl}
                onKeyDown={(event) => event.key === "Enter" && event.currentTarget.blur()}
                onBlur={(event) => {
                  const proxyUrl = event.target.value.trim();
                  if (proxyUrl !== value.proxyUrl) void updateSettings({ proxyUrl });
                }}
              />
            </Field>
            <Field data-disabled={!value.proxyUrl}>
              <FieldLabel htmlFor="proxy-token">Token</FieldLabel>
              <Input
                id="proxy-token"
                type="password"
                key={value.proxyToken}
                defaultValue={value.proxyToken}
                disabled={!value.proxyUrl}
                onKeyDown={(event) => event.key === "Enter" && event.currentTarget.blur()}
                onBlur={(event) => {
                  const proxyToken = event.target.value.trim();
                  if (proxyToken !== value.proxyToken) void updateSettings({ proxyToken });
                }}
              />
            </Field>
          </FieldGroup>
        </FieldSet>

        <FieldSet>
          <FieldLegend>Providers</FieldLegend>
          <FieldDescription>
            Credentials are stored in this browser's extension storage.
          </FieldDescription>
          <ItemGroup>
            {models.getProviders().map((provider) => {
              const check = auth.get(provider.id);
              return (
                <Item key={provider.id} variant="outline" size="sm">
                  <ItemContent>
                    <ItemTitle className="w-full justify-between">
                      {provider.name}
                      {check ? (
                        <Badge variant="secondary">
                          {check.type === "oauth" ? "Signed in" : "API key"}
                        </Badge>
                      ) : null}
                    </ItemTitle>
                  </ItemContent>
                  <ItemActions className="basis-full flex-wrap">
                    {provider.auth.apiKey?.login ? (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => actions.login(provider.id, "api_key")}
                      >
                        {check?.type === "api_key" ? "Change API key" : "Use API key"}
                      </Button>
                    ) : null}
                    {provider.auth.oauth ? (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => actions.login(provider.id, "oauth")}
                      >
                        {provider.auth.oauth.loginLabel ?? "Sign in"}
                      </Button>
                    ) : null}
                    {check ? (
                      <Button
                        variant="destructive"
                        size="sm"
                        onClick={() => actions.logout(provider.id)}
                      >
                        Disconnect
                      </Button>
                    ) : null}
                  </ItemActions>
                </Item>
              );
            })}
          </ItemGroup>
        </FieldSet>

        <FieldSet>
          <FieldLegend>Reasoning</FieldLegend>
          <Field orientation="horizontal">
            <FieldContent>
              <FieldLabel htmlFor="thinking-level">Thinking level</FieldLabel>
              <FieldDescription>For models that support it.</FieldDescription>
            </FieldContent>
            <Select
              value={value.thinkingLevel}
              onValueChange={(thinkingLevel) =>
                thinkingLevel && void updateSettings({ thinkingLevel })
              }
            >
              <SelectTrigger id="thinking-level" className="w-28">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {THINKING_LEVELS.map((level) => (
                    <SelectItem key={level} value={level}>
                      {level}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </Field>
        </FieldSet>

        <FieldSet>
          <FieldLegend>Plugins</FieldLegend>
          <FieldGroup>
            {host.plugins.map(({ plugin, error }) => (
              <Field key={plugin.id} orientation="horizontal">
                <FieldContent>
                  <FieldLabel htmlFor={`plugin-${plugin.id}`}>{plugin.name}</FieldLabel>
                  {plugin.description ? (
                    <FieldDescription>{plugin.description}</FieldDescription>
                  ) : null}
                  {error ? (
                    <FieldDescription className="text-destructive">
                      Failed to load: {error}
                    </FieldDescription>
                  ) : null}
                </FieldContent>
                <Switch
                  id={`plugin-${plugin.id}`}
                  checked={!value.disabledPlugins.includes(plugin.id)}
                  onCheckedChange={(enabled) => togglePlugin(plugin.id, enabled)}
                />
              </Field>
            ))}
            <Field orientation="horizontal">
              <FieldDescription>Plugin changes apply after a reload.</FieldDescription>
              <Button variant="outline" size="sm" onClick={() => location.reload()}>
                Reload now
              </Button>
            </Field>
          </FieldGroup>
        </FieldSet>

        {host.settingsSections.map((section) => (
          <FieldSet key={section.id}>
            <FieldLegend>{section.title}</FieldLegend>
            {section.render()}
          </FieldSet>
        ))}
      </div>
    </div>
  );
}
