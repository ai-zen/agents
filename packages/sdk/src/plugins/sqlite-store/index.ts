import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { SqliteStore } from "./SqliteStore.js";

export { SqliteStore } from "./SqliteStore.js";

export class SqliteStorePlugin implements Plugin {
  readonly id = "sqlite-store";

  constructor(private readonly store?: SqliteStore) {}

  install(app: App): void {
    app.store = this.store ?? new SqliteStore(app.paths.databaseFile, app.log, app.translator.t);
  }

  uninstall(app: App): void {
    app.store.close();
  }
}
