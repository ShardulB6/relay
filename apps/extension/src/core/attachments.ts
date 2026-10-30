import type { ConversationId } from "@earendil-works/pi-durable";

import type { KeyValueStore } from "./storage.ts";

/** A file as stored: its type and its bytes in base64. */
interface StoredFile {
  type: string;
  data: string;
}

/**
 * The files the user attached, kept per conversation so tools can hand them to pages: uploading
 * a résumé the user attached, for one. A file attached again under the same name replaces it.
 */
export class Attachments {
  #store: KeyValueStore;

  constructor(store: KeyValueStore) {
    this.#store = store;
  }

  async save(conversationId: ConversationId, files: readonly File[]): Promise<void> {
    if (files.length === 0) return;
    const stored = await this.#files(conversationId);
    for (const file of files) {
      const data = new Uint8Array(await file.arrayBuffer()).toBase64();
      stored[file.name] = { type: file.type, data };
    }
    await this.#store.set(String(conversationId), stored);
  }

  async names(conversationId: ConversationId): Promise<string[]> {
    return Object.keys(await this.#files(conversationId));
  }

  async get(conversationId: ConversationId, name: string): Promise<File | undefined> {
    const stored = (await this.#files(conversationId))[name];
    if (!stored) return undefined;
    return new File([Uint8Array.fromBase64(stored.data)], name, { type: stored.type });
  }

  delete(conversationId: ConversationId): Promise<void> {
    return this.#store.delete(String(conversationId));
  }

  async #files(conversationId: ConversationId): Promise<Record<string, StoredFile>> {
    return (await this.#store.get<Record<string, StoredFile>>(String(conversationId))) ?? {};
  }
}
