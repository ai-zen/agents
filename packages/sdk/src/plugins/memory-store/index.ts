import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { MemoryStore } from "./MemoryStore.js";

export { MemoryStore } from "./MemoryStore.js";

export class MemoryStorePlugin implements Plugin {
  readonly id = "memory-store";

  constructor(private readonly store?: MemoryStore) {}

  install(app: App): void {
    app.store = this.store ?? new MemoryStore();
  }
}
