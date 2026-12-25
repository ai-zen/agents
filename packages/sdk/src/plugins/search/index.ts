import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { searchRoutes } from "../trpc/routes/search.js";
import { Search } from "./Search.js";
import { SessionSearchSource } from "./SessionSearchSource.js";

export { Search } from "./Search.js";
export type { MessageSearchOptions, SearchDeps, SessionSearchOptions } from "./Search.js";
export { FIND_SESSION_CONTENT_TOOL, READ_SESSION_CONTENT_TOOL } from "./names.js";
export { createSessionSearchTools } from "./sessionSearchTools.js";
export type { SessionSearchDeps } from "./sessionSearchTools.js";
export { SessionSearchSource } from "./SessionSearchSource.js";
export { searchRoutes } from "../trpc/routes/search.js";

export class SearchPlugin implements Plugin {
  readonly id = "search";

  install(app: App): void {
    app.search = new Search(app);

    app.sources.register(new SessionSearchSource(app));
    app.routes.push(searchRoutes);
  }
}
