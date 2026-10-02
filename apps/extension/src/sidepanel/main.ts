import "./style.css";
import "./app.ts";

import { createApp } from "../core/app.ts";
import { plugins } from "../plugins/index.ts";
import type { RelayAppElement } from "./app.ts";

const element = document.querySelector<RelayAppElement>("relay-app")!;
try {
  element.app = await createApp(plugins);
} catch (error) {
  console.error(error);
  element.fatal = error instanceof Error ? error.message : String(error);
}
