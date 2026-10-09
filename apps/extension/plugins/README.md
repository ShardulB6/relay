# Relay plugins

Every folder here with an `index.ts` (or `index.tsx`) that default-exports a plugin is bundled into
the extension.
Add a folder, rebuild (`vp build`, or keep `vp dev` running), and reload the extension.

```ts
// plugins/hello/index.ts
import { definePlugin } from "@relay/sdk";

export default definePlugin({
  id: "hello",
  name: "Hello",
  setup(relay) {
    relay.registerCommand("hello", {
      description: "Say hello",
      handler: () => relay.ui.notify("Hello!"),
    });
  },
});
```

The built-in features (browser scripting, model providers, session persistence, core commands)
are plugins too, written against this same API. They live in `src/plugins/` and are good
references. `notes/` in this folder is a small complete example.

## What a plugin can do

| Call                                             | Purpose                                                                           |
| ------------------------------------------------ | --------------------------------------------------------------------------------- |
| `relay.on(event, handler)`                       | React to agent events, or change behavior through hooks (below).                  |
| `relay.registerTool(tool)`                       | Add a tool the model can call directly.                                           |
| `relay.registerScriptApi(api)`                   | Add tools to the model's scripts, e.g. `tools.notes.add({ text })`.               |
| `relay.registerCommand(name, command)`           | Add a `/name` command to the composer.                                            |
| `relay.registerProvider(provider)`               | Add a model provider (build one with `createProvider`).                           |
| `relay.registerPromptSection(section)`           | Add text to the system prompt.                                                    |
| `relay.registerToolRenderer(toolName, renderer)` | Control how a tool call looks in the transcript.                                  |
| `relay.registerSettingsSection(section)`         | Add a section to the settings view.                                               |
| `relay.session`                                  | `prompt()`, `abort()`, `reset()`, `restore()`, `setModel()`, `messages`, `model`. |
| `relay.storage`                                  | Storage private to the plugin: `get`, `set`, `delete`, `keys`, `watch`.           |
| `relay.ui`                                       | `notify()`, `openSettings()`, `refresh()`.                                        |
| `relay.fetch`                                    | `fetch` that goes through the Relay Proxy app when the proxy is on.               |
| `relay.models`                                   | The pi-ai model collection (providers, models, auth).                             |

## Hooks

Handlers for these events may return a value:

| Event                | Return                            | Effect                                                        |
| -------------------- | --------------------------------- | ------------------------------------------------------------- |
| `input`              | `{ text }` or `{ handled: true }` | Rewrite or consume what the user typed.                       |
| `before_agent_start` | `{ context }`                     | Give the model extra information for this prompt.             |
| `context`            | `{ messages }`                    | Change the transcript sent to the model (pruning, redaction). |
| `tool_call`          | `{ block: true, reason }`         | Refuse a tool call before it runs.                            |
| `tool_result`        | `{ content, details, isError }`   | Rewrite a tool result.                                        |

These only notify: `session_start`, `agent_start`, `agent_end`, `turn_start`, `turn_end`,
`message_start`, `message_update`, `message_end`, `tool_execution_start`,
`tool_execution_update`, `tool_execution_end`.

```ts
// Ask before the agent runs a script on a banking site.
relay.on("tool_call", async ({ toolName }) => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (toolName === "execute" && tab?.url?.includes("mybank.example")) {
    return { block: true, reason: "Scripts are not allowed on this site." };
  }
});
```

## UI

The side panel is React with [shadcn/ui](https://ui.shadcn.com) components (Base UI, Tailwind).
A tool renderer or a settings section returns a React node, so name the file `index.tsx`:

```tsx
import { Badge } from "@/components/ui/badge";

relay.registerToolRenderer("lookup", ({ args, result, isRunning }) => (
  <Badge variant="secondary">{isRunning ? "Looking up…" : "Done"}</Badge>
));
```

The renderer is called while the transcript renders. Return an element of your own component
(`<Lookup {...context} />`) if you need hooks. The components already installed are in
`src/components/ui`; add another with `pnpm dlx shadcn@latest add <name>` from `apps/extension`.

## Tools or script tools?

Relay is code-mode first: the model has one tool, `execute`, and writes scripts that call
`tools.page.*`, `tools.tabs.*` and the tools plugins add. To give the agent a new capability,
prefer a **script API**: the model can then combine it with browser actions inside one script.

```ts
import { Schema, scriptTool } from "@relay/sdk";

relay.registerScriptApi({
  name: "weather",
  description: "Current weather.",
  tools: {
    now: scriptTool({
      description: "Weather in a city.",
      input: Schema.Struct({ city: Schema.String }),
      output: Schema.Struct({ tempC: Schema.Finite, summary: Schema.String }),
      execute: async ({ city }) => lookup(city),
    }),
  },
});
```

Script tools run in the side panel, where `chrome.*` APIs are available. Inputs and results cross
into the script as JSON. Inputs are validated against the `input` schema, and the model sees a
TypeScript signature generated from both schemas next to the `description`s, so describe what
each tool does rather than its arguments. Use `Schema.Finite` rather than `Schema.Number` for
numbers unless `Infinity`/`NaN` can occur. An error thrown by `execute` reaches the script as an
exception with the same message.

Register a **tool** when the capability has nothing to do with scripting, or when its result
should be something other than text (tools may return images).
