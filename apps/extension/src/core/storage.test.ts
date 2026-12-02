import { expect, test } from "vite-plus/test";

import { chromeStore } from "./storage.ts";

test("namespaced stores list and watch only their own keys", async () => {
  const notes = chromeStore("plugin:notes");
  const other = chromeStore("plugin:other");
  const seen: unknown[] = [];
  const unwatch = notes.watch("list", (value) => seen.push(value));

  await notes.set("list", ["a"]);
  await other.set("list", ["b"]);
  await notes.set("draft", "c");
  expect((await notes.keys()).toSorted()).toEqual(["draft", "list"]);
  expect(await notes.get("list")).toEqual(["a"]);

  await notes.delete("list");
  expect(await notes.get("list")).toBeUndefined();
  expect(seen).toEqual([["a"], undefined]);
  unwatch();
});
