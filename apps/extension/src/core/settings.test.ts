import { createStore } from "jotai";
import { expect, test, vi } from "vite-plus/test";

import { settingsAtom, settingsItem, updateSettingsAtom } from "./settings.ts";

test("settings written in one side panel reach another", async () => {
  await settingsItem.setValue({ ...settingsItem.fallback, thinkingLevel: "high" });
  const first = createStore();
  const second = createStore();
  await first.set(settingsAtom.sync);
  const unwatch = await second.set(settingsAtom.sync);
  expect(second.get(settingsAtom).thinkingLevel).toBe("high");

  const changed = vi.fn();
  second.sub(settingsAtom, changed);
  const write = first.set(updateSettingsAtom, { disabledPlugins: ["notes"] });
  // The writer sees its change at once, before storage has it.
  expect(first.get(settingsAtom).disabledPlugins).toEqual(["notes"]);
  await write;
  expect(second.get(settingsAtom)).toMatchObject({
    disabledPlugins: ["notes"],
    thinkingLevel: "high",
  });
  expect(changed).toHaveBeenCalled();

  unwatch();
  await first.set(updateSettingsAtom, { disabledPlugins: [] });
  expect(second.get(settingsAtom).disabledPlugins).toEqual(["notes"]);
});
