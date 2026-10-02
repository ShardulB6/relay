import type { ExecImage } from "../plugins/browser/protocol.ts";

export const MAX_OUTPUT_CHARS = 30_000;

export function truncate(text: string, max = MAX_OUTPUT_CHARS): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}\n… [truncated ${text.length - max} characters]`;
}

function imageMimeType(bytes: Uint8Array): string | undefined {
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return "image/png";
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return "image/jpeg";
  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[8] === 0x57 && bytes[9] === 0x45) {
    return "image/webp";
  }
  return undefined;
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/**
 * Turn a script's return value into text for the model. Image bytes (e.g. from
 * `page.screenshot()`) are pulled out into `images` and replaced with a placeholder.
 */
export function serializeValue(value: unknown): { text: string; images: ExecImage[] } {
  const images: ExecImage[] = [];
  const seen = new WeakSet<object>();

  const replace = (current: unknown): unknown => {
    if (current === undefined) return undefined;
    if (typeof current === "bigint") return `${current}n`;
    if (typeof current === "function") return `[Function ${current.name || "anonymous"}]`;
    if (typeof current !== "object" || current === null) return current;

    if (current instanceof Uint8Array) {
      const mimeType = imageMimeType(current);
      if (!mimeType) return `[${current.constructor.name} ${current.byteLength} bytes]`;
      images.push({ data: toBase64(current), mimeType });
      return `[image ${images.length}]`;
    }
    if (current instanceof Error) return `${current.name}: ${current.message}`;
    if (current instanceof Date) return current.toISOString();
    if (current instanceof Map) return replace(Object.fromEntries(current));
    if (current instanceof Set) return replace([...current]);

    if (seen.has(current)) return "[Circular]";
    seen.add(current);
    if (Array.isArray(current)) return current.map(replace);

    const proto = Object.getPrototypeOf(current);
    if (proto !== Object.prototype && proto !== null) {
      // Puppeteer handles, pages, DOM nodes: not meaningful as JSON.
      return `[${current.constructor?.name ?? "Object"}]`;
    }
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(current)) out[key] = replace(entry);
    return out;
  };

  const replaced = replace(value);
  let text: string;
  if (replaced === undefined) text = "undefined";
  else if (typeof replaced === "string") text = replaced;
  else text = JSON.stringify(replaced, null, 2);
  return { text: truncate(text), images };
}

export function formatLogArgs(args: unknown[]): string {
  return args.map((arg) => (typeof arg === "string" ? arg : serializeValue(arg).text)).join(" ");
}

export function describeError(error: unknown): string {
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  return String(error);
}
