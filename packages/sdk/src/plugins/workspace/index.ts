import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { workspaceRoutes } from "../trpc/routes/workspace.js";
import { Workspaces } from "./Workspaces.js";

export { Workspaces } from "./Workspaces.js";
export type { WorkspacesDeps } from "./Workspaces.js";
export { Workspace } from "./Workspace.js";
export type { WorkspaceDeps } from "./Workspace.js";
export { assemble } from "./Assembly.js";
export type { Assembly, AssemblyRequest, AssemblyShape, Rejection } from "./Assembly.js";
export { Sources } from "./Sources.js";
export type { Candidate, Candidates, DomainName, Source } from "./Sources.js";
export { workspaceRowSchema } from "./records.js";
export type { WorkspaceRow } from "./records.js";
export type { ReloadCounts, ReloadedSource, ReloadStage, WorkspaceReloadReport } from "./reload.js";
export { workspaceRoutes } from "../trpc/routes/workspace.js";

/** 工作区：`app.workspaces` 与 `workspace.*` 路由。 */
export class WorkspacePlugin implements Plugin {
  readonly id = "workspace";

  install(app: App): void {
    app.workspaces = new Workspaces(app);

    app.routes.push(workspaceRoutes);
  }

  uninstall(app: App): void {
    app.workspaces = undefined;
  }
}
