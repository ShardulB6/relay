import { expect, test } from "vite-plus/test";

import { pluginStore } from "../../core/storage.ts";
import { maxOpenTabs, parseMaxOpenTabs, setMaxOpenTabs } from "./tabs.ts";

test("max open tabs parses whole numbers of at least 1", () => {
  expect(parseMaxOpenTabs("1")).toBe(1);
  expect(parseMaxOpenTabs(" 12 ")).toBe(12);
  for (const invalid of ["", "0", "-3", "2.5", "abc"]) {
    expect(parseMaxOpenTabs(invalid)).toBeUndefined();
  }
});

test("max open tabs defaults to 5, stores updates, and rejects invalid limits", async () => {
  const storage = pluginStore("browser");
  expect(await maxOpenTabs(storage)).toBe(5);
  await setMaxOpenTabs(storage, 8);
  expect(await maxOpenTabs(storage)).toBe(8);
  await expect(setMaxOpenTabs(storage, 0)).rejects.toThrow("at least 1");
  await expect(setMaxOpenTabs(storage, 1.5)).rejects.toThrow("at least 1");
});
