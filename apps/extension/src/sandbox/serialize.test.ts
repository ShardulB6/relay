import { expect, test } from "vite-plus/test";

import { MAX_OUTPUT_CHARS, serializeValue } from "./serialize.ts";

test("serializes plain data as JSON and strings as-is", () => {
  expect(serializeValue("hello").text).toBe("hello");
  expect(serializeValue(undefined).text).toBe("undefined");
  expect(JSON.parse(serializeValue({ a: 1, list: [1n, new Date(0)] }).text)).toEqual({
    a: 1,
    list: ["1n", "1970-01-01T00:00:00.000Z"],
  });
});

test("extracts image bytes and leaves a placeholder", () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
  const { text, images } = serializeValue({ shot: png, other: new Uint8Array([1, 2]) });
  expect(JSON.parse(text)).toEqual({ shot: "[image 1]", other: "[Uint8Array 2 bytes]" });
  expect(images).toEqual([{ data: btoa(String.fromCharCode(...png)), mimeType: "image/png" }]);
});

test("handles cycles, class instances and oversized output", () => {
  class Handle {}
  const cyclic: Record<string, unknown> = { handle: new Handle() };
  cyclic.self = cyclic;
  expect(JSON.parse(serializeValue(cyclic).text)).toEqual({
    handle: "[Handle]",
    self: "[Circular]",
  });

  const big = serializeValue("x".repeat(MAX_OUTPUT_CHARS + 10)).text;
  expect(big).toContain("[truncated 10 characters]");
});
