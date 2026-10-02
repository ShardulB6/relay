import { definePlugin } from "@relay/sdk";

// Example user plugin. It gives the agent a `notes` API inside its scripts and adds a /notes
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
      description:
        "The user's saved notes. `notes.add(text, url?)` saves a note and returns the new count; `notes.list()` returns `[{ text, url, createdAt }]`; `notes.clear()` deletes all notes.",
      methods: {
        async add(text: string, url?: string) {
          const notes = [...(await load()), { text, url, createdAt: Date.now() }];
          await relay.storage.set("notes", notes);
          return notes.length;
        },
        list: load,
        clear: () => relay.storage.delete("notes"),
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
