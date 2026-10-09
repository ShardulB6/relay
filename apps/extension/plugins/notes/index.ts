import { definePlugin, Schema, scriptTool } from "@relay/sdk";

// Example user plugin. It gives the agent `tools.notes.*` inside its scripts and adds a /notes
// command. Delete this folder, or copy it as a starting point for your own plugin.

interface Note {
  text: string;
  url?: string;
  createdAt: number;
}

export default definePlugin({
  id: "notes",
  name: "Notes",
  description: "Lets the agent save notes for you. List them with /notes.",
  setup(relay) {
    const load = async () => (await relay.storage.get<Note[]>("notes")) ?? [];

    relay.registerScriptApi({
      name: "notes",
      description: "The user's saved notes.",
      tools: {
        add: scriptTool({
          description: "Save a note. Returns the new number of notes.",
          input: Schema.Struct({ text: Schema.String, url: Schema.optionalKey(Schema.String) }),
          output: Schema.Finite,
          execute: async ({ text, url }) => {
            const notes = [...(await load()), { text, url, createdAt: Date.now() }];
            await relay.storage.set("notes", notes);
            return notes.length;
          },
        }),
        list: scriptTool({
          description: "Every saved note.",
          input: Schema.Struct({}),
          output: Schema.Array(
            Schema.Struct({
              text: Schema.String,
              url: Schema.optionalKey(Schema.String),
              createdAt: Schema.Finite,
            }),
          ),
          execute: load,
        }),
        clear: scriptTool({
          description: "Delete all notes.",
          input: Schema.Struct({}),
          execute: () => relay.storage.delete("notes"),
        }),
      },
    });

    relay.registerCommand("notes", {
      description: "Show saved notes",
      async handler() {
        const notes = await load();
        relay.ui.notify(
          notes.length > 0 ? notes.map((note) => `• ${note.text}`).join("\n") : "No notes yet.",
        );
      },
    });
  },
});
