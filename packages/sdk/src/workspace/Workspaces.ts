import type { App } from "../app/App.js";
import type { WorkspaceRow } from "./records.js";
import { Workspace } from "./Workspace.js";

/**
 * 项目那一对表：行永远在，活物有人在用才有。
 *
 * 这里会出什么错：今天没有任何一处往 live 里写 —— 活物的创建者要等按目录发现那一步；
 * get() 因此一律给 undefined，调用方必须处理这个分支。
 */
export type WorkspacesDeps = Pick<App, "store">;

export class Workspaces {
  private readonly live = new Map<string, Promise<Workspace>>();

  constructor(private readonly app: WorkspacesDeps) {}

  /** 行永远在；id 认不出来时给 undefined */
  row(id: string): WorkspaceRow | undefined {
    return this.app.store.workspaces.get(id);
  }

  /** 后建的项目排在前面 */
  list(): WorkspaceRow[] {
    return this.app.store.workspaces.list();
  }

  /** 活物可能不在；在的时候只造一份 */
  get(id: string): Promise<Workspace> | undefined {
    return this.live.get(id);
  }
}
