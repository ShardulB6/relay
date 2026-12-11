import { useCallback, useEffect, useState, type SubmitEvent } from "react";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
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
import { Item, ItemActions, ItemContent, ItemTitle } from "@/components/ui/item";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

import { errorMessage } from "../../core/errors.ts";
import type { KeyValueStore } from "../../core/storage.ts";
import {
  DEFAULT_POLICY_KEY,
  parseSite,
  SitePolicies,
  SITES_KEY,
  type DefaultPolicy,
  type SiteList,
  type SitePolicy,
} from "./sites.ts";
import {
  DEFAULT_MAX_OPEN_TABS,
  MAX_OPEN_TABS_ERROR,
  MAX_OPEN_TABS_KEY,
  maxOpenTabs,
  parseMaxOpenTabs,
  setMaxOpenTabs,
} from "./tabs.ts";

const POLICY_LABELS: Record<SitePolicy, string> = {
  ask: "Ask first",
  allow: "Allow",
  block: "Block",
};

function PolicySelect<P extends SitePolicy>({
  id,
  value,
  policies,
  onChange,
}: {
  id?: string;
  value: P;
  policies: readonly P[];
  onChange: (policy: P) => void;
}) {
  return (
    <Select value={value} onValueChange={(next) => next && onChange(next as P)}>
      <SelectTrigger id={id} size="sm" className="w-32">
        <SelectValue>{() => POLICY_LABELS[value]}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        {policies.map((policy) => (
          <SelectItem key={policy} value={policy}>
            {POLICY_LABELS[policy]}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** Lets the user decide, site by site, what the agent may do without asking. */
export function BrowserSettings({ storage }: { storage: KeyValueStore }) {
  const [policies] = useState(() => new SitePolicies(storage));
  const [sites, setSites] = useState<SiteList>({});
  const [fallback, setFallback] = useState<DefaultPolicy>("ask");
  const [maxTabs, setMaxTabsState] = useState(DEFAULT_MAX_OPEN_TABS);
  const [maxTabsDraft, setMaxTabsDraft] = useState(String(DEFAULT_MAX_OPEN_TABS));
  const [draft, setDraft] = useState("");
  const [draftPolicy, setDraftPolicy] = useState<SitePolicy>("block");
  const [error, setError] = useState<string>();

  const refreshPolicies = useCallback(async () => {
    setSites(await policies.list());
    setFallback(await policies.defaultPolicy());
  }, [policies]);

  const refreshMaxTabs = useCallback(async () => {
    const limit = await maxOpenTabs(storage);
    setMaxTabsState(limit);
    setMaxTabsDraft(String(limit));
  }, [storage]);

  useEffect(() => {
    void refreshPolicies();
    void refreshMaxTabs();
    const unwatch = [
      storage.watch(SITES_KEY, () => void refreshPolicies()),
      storage.watch(DEFAULT_POLICY_KEY, () => void refreshPolicies()),
      storage.watch(MAX_OPEN_TABS_KEY, () => void refreshMaxTabs()),
    ];
    return () => unwatch.forEach((off) => off());
  }, [refreshMaxTabs, refreshPolicies, storage]);

  const run = (action: () => Promise<void>) =>
    void action().then(
      () => setError(undefined),
      (cause: unknown) => setError(errorMessage(cause)),
    );

  const changeMaxTabs = (value: string) => {
    setMaxTabsDraft(value);
    if (error === MAX_OPEN_TABS_ERROR) setError(undefined);
  };

  const commitMaxTabs = () => {
    if (!maxTabsDraft.trim()) {
      setMaxTabsDraft(String(maxTabs));
      if (error === MAX_OPEN_TABS_ERROR) setError(undefined);
      return;
    }
    const parsed = parseMaxOpenTabs(maxTabsDraft);
    if (parsed === undefined) {
      setError(MAX_OPEN_TABS_ERROR);
      return;
    }
    setMaxTabsDraft(String(parsed));
    if (parsed !== maxTabs) run(() => setMaxOpenTabs(storage, parsed));
    else if (error === MAX_OPEN_TABS_ERROR) setError(undefined);
  };

  const add = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const site = parseSite(draft);
    if (!site) {
      setError(`“${draft}” is not a site. Enter one such as example.com.`);
      return;
    }
    run(async () => {
      await policies.set(site, draftPolicy);
      setDraft("");
    });
  };

  const listed = Object.entries(sites).sort(([a], [b]) => a.localeCompare(b));

  return (
    <div className="flex flex-col gap-6">
      <FieldDescription>
        Relay asks before it reads or goes to a site you didn’t name in your message, submits or
        sends something, uploads a file, runs its own JavaScript on a page, or closes a tab it
        didn’t open. It never types passwords, payment card details or one-time codes: it asks you
        to enter them in the tab.
      </FieldDescription>

      {error ? (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}

      <Field orientation="horizontal">
        <FieldContent>
          <FieldLabel htmlFor="browser-max-tabs">Max open tabs</FieldLabel>
          <FieldDescription>How many tabs Relay can have open at once.</FieldDescription>
        </FieldContent>
        <Input
          id="browser-max-tabs"
          type="number"
          min={1}
          step={1}
          inputMode="numeric"
          value={maxTabsDraft}
          aria-invalid={error === MAX_OPEN_TABS_ERROR}
          className="w-20 tabular-nums"
          onChange={(event) => changeMaxTabs(event.target.value)}
          onBlur={commitMaxTabs}
          onKeyDown={(event) => {
            if (event.key === "Enter") commitMaxTabs();
          }}
        />
      </Field>

      <Field orientation="horizontal">
        <FieldContent>
          <FieldLabel htmlFor="browser-default-policy">Other sites</FieldLabel>
          <FieldDescription>For sites not listed below.</FieldDescription>
        </FieldContent>
        <PolicySelect
          id="browser-default-policy"
          value={fallback}
          policies={["ask", "allow"] as const}
          onChange={(policy) => run(() => policies.setDefault(policy))}
        />
      </Field>

      <FieldSet>
        <FieldLegend>Sites</FieldLegend>
        <FieldDescription>
          A site’s rule covers its subdomains too. Blocked sites cannot be read or controlled at
          all.
        </FieldDescription>
        <FieldGroup className="gap-2">
          {listed.length === 0 ? (
            <p className="text-sm text-muted-foreground">No sites yet.</p>
          ) : null}
          {listed.map(([site, policy]) => (
            <Item key={site} variant="outline" size="sm">
              <ItemContent className="min-w-0">
                <ItemTitle className="wrap-anywhere">{site}</ItemTitle>
              </ItemContent>
              <ItemActions>
                <PolicySelect
                  value={policy}
                  policies={["ask", "allow", "block"] as const}
                  onChange={(next) => run(() => policies.set(site, next))}
                />
                <Button variant="ghost" size="sm" onClick={() => run(() => policies.remove(site))}>
                  Remove
                </Button>
              </ItemActions>
            </Item>
          ))}
        </FieldGroup>
        <form onSubmit={add} className="flex flex-wrap items-center gap-2">
          <Input
            aria-label="Site"
            placeholder="example.com"
            value={draft}
            spellCheck={false}
            className="min-w-0 flex-1 basis-40"
            onChange={(event) => setDraft(event.target.value)}
          />
          <PolicySelect
            value={draftPolicy}
            policies={["ask", "allow", "block"] as const}
            onChange={setDraftPolicy}
          />
          <Button type="submit" variant="outline" size="sm" disabled={!draft.trim()}>
            Add
          </Button>
        </form>
      </FieldSet>
    </div>
  );
}
