import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { searchRoutes } from "../trpc/routes/search.js";
import { Search } from "./Search.js";

export { Search } from "./Search.js";
export type { MessageSearchOptions, SearchDeps, SessionSearchOptions } from "./Search.js";
export { searchRoutes } from "../trpc/routes/search.js";

export class SearchPlugin implements Plugin {
  readonly id = "search";

  install(app: App): void {
    app.search = new Search(app);

    app.routes.push(searchRoutes);
  }

  uninstall(app: App): void {
    app.search = undefined;
  }
}
