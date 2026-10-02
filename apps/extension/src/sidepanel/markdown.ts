import DOMPurify from "dompurify";
import type { TemplateResult } from "lit";
import { html } from "lit";
import { unsafeHTML } from "lit/directives/unsafe-html.js";
import { marked } from "marked";

// Model output is untrusted: sanitize the rendered HTML and keep links from taking over the panel.
DOMPurify.addHook("afterSanitizeAttributes", (node) => {
  if (node.tagName === "A") {
    node.setAttribute("target", "_blank");
    node.setAttribute("rel", "noopener noreferrer");
  }
});

// Finished messages never change, so their rendered form is cached per source string.
const cache = new Map<string, TemplateResult>();
const CACHE_LIMIT = 500;

export function markdown(text: string, cacheable = true): TemplateResult {
  const cached = cache.get(text);
  if (cached) return cached;
  const rendered = html`${unsafeHTML(
    DOMPurify.sanitize(marked.parse(text, { async: false, gfm: true })),
  )}`;
  // Text that is still streaming changes on every delta and would only churn the cache.
  if (!cacheable) return rendered;
  if (cache.size >= CACHE_LIMIT) cache.clear();
  cache.set(text, rendered);
  return rendered;
}
