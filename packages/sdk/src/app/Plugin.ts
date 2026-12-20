import type { App } from "./App.js";

export interface Plugin {
  readonly id: string;

  readonly requires?: readonly string[];
  install(app: App): void;
}
