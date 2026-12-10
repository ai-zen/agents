import type { App } from "../app/App.js";
import type { WorkspaceRow } from "./records.js";

/** 一个目录的活物：装配引擎与它持有的那些连接属于后面几步，今天这里只有身份。 */
export type WorkspaceDeps = Pick<App, "workspaces">;

export class Workspace {
  constructor(
    private readonly app: WorkspaceDeps,
    readonly id: string,
  ) {}

  /** 行每次现取，不存第二份 */
  row(): WorkspaceRow | undefined {
    return this.app.workspaces.row(this.id);
  }
}
