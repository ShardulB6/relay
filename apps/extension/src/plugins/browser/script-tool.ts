import { Tool, toolError } from "@opencode/codemode";
import { Effect } from "effect";

/**
 * Tools that model-written scripts call as `tools.<name>.<tool>(input)`. They run in the side
 * panel with chrome.* access. Inputs and results cross into the script as JSON, so declare them
 * with Effect schemas: inputs are validated, and the model sees the signatures generated from them.
 */
export interface ScriptApi {
  name: string;
  /** Shown to the model above the tool signatures: what the API is for. */
  description: string;
  tools: Record<string, Tool.Tool>;
}

type ScriptToolOptions<I extends Tool.SchemaType, O extends Tool.SchemaType | undefined> = Omit<
  Tool.Options<I, O>,
  "execute"
> & {
  execute: (
    input: Parameters<Tool.Options<I, O>["execute"]>[0],
  ) => Promise<Effect.Success<ReturnType<Tool.Options<I, O>["execute"]>>>;
};

/** `Tool.make` with an async `execute`; a thrown error reaches the script with its message. */
export function scriptTool<
  I extends Tool.SchemaType,
  const O extends Tool.SchemaType | undefined = undefined,
>({ execute, ...options }: ScriptToolOptions<I, O>): Tool.Tool {
  return Tool.make<I, O>({
    ...options,
    execute: (input) =>
      Effect.tryPromise({
        try: () => execute(input),
        catch: (error) => toolError(error instanceof Error ? error.message : String(error)),
      }),
  });
}
