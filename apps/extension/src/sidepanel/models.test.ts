import { describe, expect, test } from "vite-plus/test";

import { legacyModels } from "./models.tsx";

function legacyIds(provider: string, ids: string[]): string[] {
  return [...legacyModels(ids.map((id) => ({ provider, id })))].map((model) => model.id);
}

describe("legacyModels", () => {
  test("marks models a newer version of the same line supersedes", () => {
    expect(
      legacyIds("openai-codex", [
        "gpt-5.6-luna",
        "gpt-5.6-sol",
        "gpt-5.6-terra",
        "gpt-6-astra",
        "gpt-6-luna",
        "gpt-6-sol",
        "gpt-6.1-sol",
        "gpt-6.1-terra",
      ]),
    ).toEqual(["gpt-5.6-luna", "gpt-5.6-sol", "gpt-5.6-terra", "gpt-6-sol"]);
  });

  test("compares versions by number, part by part", () => {
    expect(legacyIds("openai", ["gpt-5", "gpt-5.1", "o1", "o3", "x-4.20", "x-4.7"])).toEqual([
      "gpt-5",
      "o1",
      "x-4.7",
    ]);
  });

  test("keeps different lines and providers apart", () => {
    expect(legacyIds("openai", ["gpt-5-mini", "gpt-5.4", "gpt-5.6-cyber"])).toEqual([]);
    expect(
      [
        ...legacyModels([
          { provider: "openai", id: "gpt-5.5" },
          { provider: "openai-codex", id: "gpt-5.4" },
          { provider: "openrouter", id: "openai/gpt-5.4" },
          { provider: "openrouter", id: "openai/gpt-5.5" },
        ]),
      ].map((model) => model.id),
    ).toEqual(["openai/gpt-5.4"]);
  });

  test("does not read parameter counts or organisations as versions", () => {
    expect(legacyIds("openrouter", ["openai/gpt-oss-20b", "openai/gpt-oss-120b"])).toEqual([]);
    expect(legacyIds("openrouter", ["01-ai/yi-large", "02-ai/yi-large"])).toEqual([]);
    expect(legacyIds("openrouter", ["qwen/qwen3.5-27b", "qwen/qwen3.6-27b"])).toEqual([
      "qwen/qwen3.5-27b",
    ]);
  });
});
