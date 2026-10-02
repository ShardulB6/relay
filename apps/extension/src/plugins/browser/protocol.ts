// Messages exchanged between the side panel (host) and the script sandbox iframe.

/** A host-side API exposed to scripts as `name.method(...)`. */
export interface ScriptApiManifest {
  name: string;
  methods: string[];
}

export interface ExecImage {
  /** base64 */
  data: string;
  mimeType: string;
}

export interface ExecResult {
  ok: boolean;
  /** Serialized return value (when ok). */
  value?: string;
  /** Error message and stack (when not ok). */
  error?: string;
  logs: string[];
  images: ExecImage[];
}

export type HostMessage =
  | { type: "init"; apis: ScriptApiManifest[] }
  | { type: "exec"; id: string; code: string; tabId: number | null; pageError?: string }
  | { type: "cdp"; tabId: number; message: string }
  | { type: "cdp-closed"; tabId: number }
  | { type: "rpc-result"; id: number; ok: true; value: unknown }
  | { type: "rpc-result"; id: number; ok: false; error: string };

export type SandboxMessage =
  | { type: "ready" }
  | { type: "cdp"; tabId: number; message: string }
  | { type: "rpc"; id: number; api: string; method: string; args: unknown[] }
  | { type: "log"; execId: string; line: string }
  | { type: "exec-result"; id: string; result: ExecResult };

/** First message posted to the sandbox window; carries the MessagePort used afterwards. */
export const CONNECT_MESSAGE = "relay:connect";
