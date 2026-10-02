/** Async key-value storage. Values must be JSON-serializable. */
export interface KeyValueStore {
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
  /** Keys in this store (without the store's own prefix). */
  keys(): Promise<string[]>;
}

/** A namespaced view of chrome.storage.local. */
export function chromeStore(namespace: string): KeyValueStore {
  const prefix = `${namespace}:`;
  return {
    async get<T>(key: string) {
      const full = prefix + key;
      return (await chrome.storage.local.get(full))[full] as T | undefined;
    },
    set: (key, value) => chrome.storage.local.set({ [prefix + key]: value }),
    delete: (key) => chrome.storage.local.remove(prefix + key),
    async keys() {
      const all = await chrome.storage.local.get(null);
      return Object.keys(all)
        .filter((key) => key.startsWith(prefix))
        .map((key) => key.slice(prefix.length));
    },
  };
}

export function memoryStore(): KeyValueStore {
  const data = new Map<string, unknown>();
  return {
    get: async <T>(key: string) => structuredClone(data.get(key)) as T | undefined,
    set: async (key, value) => void data.set(key, structuredClone(value)),
    delete: async (key) => void data.delete(key),
    keys: async () => [...data.keys()],
  };
}
