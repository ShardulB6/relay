import type { ConnectionTransport } from "puppeteer-core/lib/puppeteer/puppeteer-core-browser.js";

/**
 * Puppeteer transport for one tab. The sandbox has no chrome.* access, so CDP messages are
 * piped over the MessagePort to the host, which forwards them through chrome.debugger.
 */
export class PortTransport implements ConnectionTransport {
  onmessage?: (message: string) => void;
  onclose?: () => void;
  #send: (message: string) => void;
  #closed = false;

  constructor(send: (message: string) => void) {
    this.#send = send;
  }

  send(message: string): void {
    if (!this.#closed) this.#send(message);
  }

  /** Called when the host reports the debugger detached from the tab. */
  remoteClosed(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.onclose?.();
  }

  close(): void {
    this.#closed = true;
  }
}
