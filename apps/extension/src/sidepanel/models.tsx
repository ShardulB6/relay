import type { Api, Model } from "@earendil-works/pi-ai";
import { ChevronDownIcon } from "lucide-react";

import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { SelectGroup, SelectItem, SelectLabel } from "@/components/ui/select";

import type { RelayApp } from "../core/app.ts";

type ModelRef = { provider: string; id: string };

/** A model's value in a model select. */
export function modelKey(model: ModelRef): string {
  return `${model.provider}/${model.id}`;
}

/** The model a `modelKey` value names. Model ids may contain slashes; the provider id never does. */
export function parseModelKey(value: string | null): ModelRef | undefined {
  const [provider, ...rest] = (value ?? "").split("/");
  return provider && rest.length > 0 ? { provider, id: rest.join("/") } : undefined;
}

/** `selected`, if it is one of `models`. */
export function findModel(
  models: readonly Model<Api>[],
  selected: ModelRef | undefined,
): Model<Api> | undefined {
  return selected && models.find((model) => modelKey(model) === modelKey(selected));
}

/**
 * The first version number in a model name, like the 6.1 in gpt-6.1-sol. A number followed by "b"
 * counts parameters (gpt-oss-120b) rather than naming a version.
 */
const VERSION = /(?<![\d.])\d+(?:\.\d+)*(?![\d.]|b)/;

/**
 * A model id split into its line (the id with its version swapped for "#") and its version. The
 * version is looked for after the last slash, so an organisation prefix (openai/) is not mistaken
 * for part of it.
 */
function release(id: string): { line: string; version: number[] } | undefined {
  const start = id.lastIndexOf("/") + 1;
  const match = VERSION.exec(id.slice(start));
  if (!match) return undefined;
  const at = start + match.index;
  return {
    line: `${id.slice(0, at)}#${id.slice(at + match[0].length)}`,
    version: match[0].split(".").map(Number),
  };
}

/** Whether version `a` comes after `b`, treating missing parts as 0. */
function isNewer(a: readonly number[], b: readonly number[]): boolean {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const difference = (a[i] ?? 0) - (b[i] ?? 0);
    if (difference !== 0) return difference > 0;
  }
  return false;
}

/**
 * The models in `models` that a newer version of the same line from the same provider supersedes,
 * like gpt-6-sol once gpt-6.1-sol is served.
 */
export function legacyModels<T extends ModelRef>(models: readonly T[]): Set<T> {
  const latest = new Map<string, number[]>();
  const releases = models.map((model) => {
    const found = release(model.id);
    if (!found) return undefined;
    const key = `${model.provider}/${found.line}`;
    const newest = latest.get(key);
    if (!newest || isNewer(found.version, newest)) latest.set(key, found.version);
    return { key, version: found.version };
  });
  return new Set(
    models.filter((_, index) => {
      const found = releases[index];
      return found !== undefined && isNewer(latest.get(found.key) ?? [], found.version);
    }),
  );
}

function ModelItem({ model }: { model: Model<Api> }) {
  return <SelectItem value={modelKey(model)}>{model.name}</SelectItem>;
}

/**
 * `models` as select options, grouped by the provider serving them. Each provider's legacy models
 * sit in a collapsed section at the end of its group, open from the start when `selected` is one.
 */
export function ModelOptions({
  app,
  models,
  selected,
}: {
  app: RelayApp;
  models: readonly Model<Api>[];
  selected: Model<Api> | undefined;
}) {
  const legacy = legacyModels(models);
  return [...Map.groupBy(models, (model) => model.provider)].map(([providerId, list]) => {
    const older = list.filter((model) => legacy.has(model));
    return (
      <SelectGroup key={providerId}>
        <SelectLabel>{app.models.getProvider(providerId)?.name ?? providerId}</SelectLabel>
        {list
          .filter((model) => !legacy.has(model))
          .map((model) => (
            <ModelItem key={modelKey(model)} model={model} />
          ))}
        {older.length > 0 && (
          <Collapsible defaultOpen={selected !== undefined && older.includes(selected)}>
            <CollapsibleTrigger className="group/legacy flex w-full cursor-default items-center gap-1.5 rounded-md py-1 pr-2 pl-1.5 text-left outline-hidden select-none hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent">
              <span className="flex flex-1 flex-col">
                <span className="text-sm">Legacy models</span>
                <span className="text-xs text-muted-foreground">
                  {older.length} {older.length === 1 ? "model" : "models"}
                </span>
              </span>
              <ChevronDownIcon className="size-4 text-muted-foreground transition-transform group-data-panel-open/legacy:rotate-180" />
            </CollapsibleTrigger>
            <CollapsibleContent>
              {older.map((model) => (
                <ModelItem key={modelKey(model)} model={model} />
              ))}
            </CollapsibleContent>
          </Collapsible>
        )}
      </SelectGroup>
    );
  });
}
