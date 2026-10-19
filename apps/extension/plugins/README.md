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

The built-in browser control is a plugin too, written against this same API. It lives in
`src/plugins/browser/` and is a good reference. Model providers are part of the core; plugins
cannot add them.

The agent runs on [pi-durable](https://www.npmjs.com/package/@earendil-works/pi-durable), which
stores every conversation in SQLite in the extension's private file system. What the model sees and
what it can call (tools, system prompt sections, hooks on tool calls) are pi-durable
**extensions**, which a plugin installs with `relay.registerExtension`.

## What a plugin can do

| Call                                     | Purpose                                                                    |
| ---------------------------------------- | -------------------------------------------------------------------------- |
| `relay.on(event, handler)`               | React to agent events, or change behavior through hooks (below).           |
| `relay.registerExtension(extension)`     | Add tools, system prompt sections and tool hooks (pi-durable extension).   |
| `relay.registerCommand(name, command)`   | Add a `/name` command to the composer.                                     |
| `relay.registerToolView(toolName, view)` | Control how a tool call looks in the transcript.                           |
| `relay.registerSettingsSection(section)` | Add a section to the settings view.                                        |
| `relay.session`                          | `prompt()`, `abort()`, `reset()`, `setModel()`, `conversationId`, `model`. |
| `relay.storage`                          | Storage private to the plugin: `get`, `set`, `delete`, `keys`, `watch`.    |
| `relay.ui`                               | `notify()`, `openSettings()`, `refresh()`.                                 |
| `relay.fetch`                            | `fetch` that goes through the Relay Proxy app when the proxy is on.        |
| `relay.models`                           | The pi-ai model collection (providers, models, auth), read-only.           |

## Extensions

`@relay/sdk` re-exports pi-durable's `defineExtension`, `defineTool`, `section` and `hook`, and
TypeBox's `Type` for tool schemas. An extension applies to every conversation from the next model
request on.

```ts
import { defineExtension, defineTool, hook, section, ToolTask, Type } from "@relay/sdk";

relay.registerExtension(
  defineExtension({
    name: "weather",
    sections: [section("weather", () => "Use the weather tool for forecasts.")],
    tools: [
      defineTool({
        name: "weather",
        description: "The forecast for a city.",
        parameters: Type.Object({ city: Type.String() }),
        execute: async ({ city }) => ({
          output: [{ type: "text", text: await forecast(city) }],
        }),
      }),
    ],
  }),
);
```

A tool is offered to the model directly unless it sets `callers: ["tools"]`; then only scripts
call it (see [Tools](#tools)).

Hooks run inside the agent. A `beforeTool` hook can refuse a call:

```ts
// Refuse scripts while the active tab is a banking site.
hook(ToolTask, {
  beforeTool: async (call) => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (call.name === "codemode" && tab?.url?.includes("mybank.example")) {
      return { block: "Scripts are not allowed on this site." };
    }
  },
});
```

## Events

Handlers for these events may return a value:

| Event                | Return                            | Effect                                            |
| -------------------- | --------------------------------- | ------------------------------------------------- |
| `input`              | `{ text }` or `{ handled: true }` | Rewrite or consume what the user typed.           |
| `before_agent_start` | `{ context }`                     | Give the model extra information for this prompt. |

`conversation_start` (`reason: "startup" | "new"`) notifies when the side panel opens a
conversation. pi-durable's agent events of the open conversation notify too: `run_start`,
`run_end`, `turn_start`, `turn_end`, `message_start`, `message_update`, `message_end`,
`tool_execution_start`, `tool_execution_update`, `tool_execution_end` and others. They are
delivered after they are stored, so a run that continues after the panel reopens notifies again.

## UI

The side panel is React with [shadcn/ui](https://ui.shadcn.com) components (Base UI, Tailwind).
A tool view or a settings section returns a React node, so name the file `index.tsx`:

```tsx
import { Badge } from "@/components/ui/badge";

relay.registerToolView("lookup", {
  label: "Look up",
  render: ({ isRunning }) => (
    <Badge variant="secondary">{isRunning ? "Looking up…" : "Done"}</Badge>
  ),
});
```

`render` is called while the transcript renders. Return an element of your own component
(`<Lookup {...context} />`) if you need hooks. The components already installed are in
`src/components/ui`; add another with `pnpm dlx shadcn@latest add <name>` from `apps/extension`.

## Background

Work that must happen while the side panel is closed goes in a `background.ts` next to
`index.ts`. It runs in the extension's service worker each time the worker starts, whether or not
the plugin is enabled, so check `relay.enabled()` before acting. Add `chrome.*` listeners
synchronously inside `setup`, so the event that woke the worker reaches them.

```ts
// plugins/hello/background.ts
import { defineBackgroundPlugin } from "@relay/sdk";

export default defineBackgroundPlugin({
  id: "hello",
  setup(relay) {
    chrome.tabs.onCreated.addListener(async () => {
      if (!(await relay.enabled())) return;
      await relay.storage.set("lastTabOpenedAt", Date.now());
    });
  },
});
```

The background half gets `relay.enabled()` and the same `relay.storage` as the side-panel half.
Use storage to share state between them.

## Tools

Relay is code-mode first: the model gets one tool, `codemode`, and writes scripts that call
`tools.page_*` and `tools.tabs_*`. Any tool with `callers: ["tools"]` is callable from scripts;
one with a `structuredOutputSchema` returns its `structuredOutput` to the script, and one without
returns its text output. Tools may return text or images.
