import type { App } from "./App.js";

export interface Plugin {
  readonly id: string;

  readonly requires?: readonly string[];
  install(app: App): void;
  start?(app: App): void | Promise<void>;
  uninstall?(app: App): void | Promise<void>;
}
