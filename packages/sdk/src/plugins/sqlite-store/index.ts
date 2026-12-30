import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { SqliteStore } from "./SqliteStore.js";

export { SqliteStore } from "./SqliteStore.js";

export class SqliteStorePlugin implements Plugin {
  readonly id = "sqlite-store";

  constructor(private readonly store?: SqliteStore) {}

  async install(app: App): Promise<void> {
    app.store =
      this.store ?? (await SqliteStore.open(app.paths.databaseFile, app.log, app.translator.t));
  }

  async uninstall(app: App): Promise<void> {
    await app.store.close();
  }
}
