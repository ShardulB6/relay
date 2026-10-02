import { defineConfig } from "vite-plus";

export default defineConfig({
  // Tauri prints its own output; keep it visible. The port is fixed in tauri.conf.json.
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    watch: { ignored: ["**/src-tauri/**", "**/core/**", "**/target/**"] },
  },
});
