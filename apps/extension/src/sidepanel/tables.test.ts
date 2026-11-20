import { expect, test } from "vite-plus/test";

import { MIN_COLUMN_WIDTH, resizedWidth } from "./tables.ts";

test("a resized column follows the pointer in whole pixels, down to a minimum width", () => {
  expect(resizedWidth(120, 30.4)).toBe(150);
  expect(resizedWidth(120, -60)).toBe(60);
  expect(resizedWidth(120, -500)).toBe(MIN_COLUMN_WIDTH);
});
