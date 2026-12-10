import { randomUUID } from "node:crypto";
import { basename, resolve } from "node:path";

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

  /**
   * 认目录：同一个 cwd 就是同一个项目。没有就建一行，有就把它交回来。
   * 路径归一化只在这一处做（相对路径按进程的工作目录展开）；别处再来一遍就是两个真相，
   * 同一个目录会以两种写法各建一行。
   */
  ensure(cwd: string, name?: string): WorkspaceRow {
    const absolute = resolve(cwd);
    const existing = this.app.store.workspaces.byCwd(absolute);
    if (existing !== undefined) return existing;
    const row: WorkspaceRow = {
      id: randomUUID(),
      cwd: absolute,
      name: name ?? basename(absolute),
      createdAt: Date.now(),
    };
    this.app.store.workspaces.put(row);
    return row;
  }

  /** 活物可能不在；在的时候只造一份 */
  get(id: string): Promise<Workspace> | undefined {
    return this.live.get(id);
  }
}
