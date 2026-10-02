import { definePlugin } from "../../core/plugin.ts";

export default definePlugin({
  id: "commands",
  name: "Core commands",
  description: "/new, /model and /settings.",
  setup(relay) {
    relay.registerCommand("new", {
      description: "Start a new conversation",
      handler: () => relay.session.reset(),
    });

    relay.registerCommand("settings", {
      description: "Open settings",
      handler: () => relay.ui.openSettings(),
    });

    relay.registerCommand("model", {
      description: "Switch model: /model <provider>/<model-id>",
      async handler(args) {
        const target = args.trim();
        if (!target) return relay.ui.openSettings();
        // Model ids may contain slashes; the provider id never does.
        const slash = target.indexOf("/");
        const provider = target.slice(0, slash);
        const id = target.slice(slash + 1);
        if (slash < 0 || !relay.models.getModel(provider, id)) {
          return relay.ui.notify(`Unknown model "${target}". Use <provider>/<model-id>.`, "error");
        }
        await relay.session.setModel(provider, id);
        relay.ui.notify(`Model set to ${provider}/${id}`);
      },
    });
  },
});
