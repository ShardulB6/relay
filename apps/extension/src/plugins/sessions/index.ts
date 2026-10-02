import type { AgentMessage } from "@earendil-works/pi-agent-core";

import { definePlugin } from "../../core/plugin.ts";

interface SavedSession {
  messages: AgentMessage[];
}

export default definePlugin({
  id: "sessions",
  name: "Session persistence",
  description: "Restores the last conversation when the side panel reopens.",
  setup(relay) {
    // Saved once the agent is idle, when the transcript has no half-finished tool calls.
    relay.on("agent_end", () =>
      relay.storage.set("last", { messages: relay.session.messages } satisfies {
        messages: readonly AgentMessage[];
      }),
    );
    relay.on("session_start", async ({ reason }) => {
      if (reason === "new") return relay.storage.delete("last");
      const saved = await relay.storage.get<SavedSession>("last");
      if (saved?.messages.length) await relay.session.restore(saved.messages);
    });
  },
});
