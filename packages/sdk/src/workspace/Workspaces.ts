import { randomUUID } from "node:crypto";
import { basename, resolve } from "node:path";

import type { App } from "../app/App.js";
import { HostError } from "../shared/hostError.js";
import type { WorkspaceRow } from "./records.js";
import { Workspace } from "./Workspace.js";

/**
 * 项目那一对表：行永远在，活物有人在用才有。
 *
 * 活物由 `open` 造：第一次要它的时候把这个目录发现一遍，同一段只造一份。
 * 这里会出什么错：两处各造一个活物，同一个目录被发现两遍，两个活物手上的候选也不是同一份。
 */
export type WorkspacesDeps = Pick<App, "store" | "sessions" | "sources" | "has" | "workspaces">;

/** 删一个项目连带没掉的东西：会话几段、消息几条、排队几条 */
export interface RemovedWorkspace {
  readonly sessions: number;
  readonly messages: number;
  readonly inbox: number;
}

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

  /**
   * 要这个目录的活物：没造过就造一份并把发现跑完，造过就交回同一个 promise。
   * 同一段两次 `open` 拿到的是同一个活物：发现只跑一次，候选也只有一份。
   * 行不在就是 `not-found`：给一个没有行的地方造活物，发现出来的能力无处可装。
   * 这里会出什么错：把活物先推进表再跑发现，另一处拿到的是一个还没发现完的活物，
   * 那一刻的装配结果里一把工具都没有。
   */
  open(id: string): Promise<Workspace> {
    const existing = this.live.get(id);
    if (existing !== undefined) return existing;
    if (this.row(id) === undefined) {
      throw new HostError(
        "not-found",
        "workspace-missing",
        `Cannot open workspace "${id}": no such workspace row`,
        { entity: "workspace", workspaceId: id },
      );
    }
    const workspace = new Workspace(this.app, id);
    const opened = workspace.discover().then(
      () => workspace,
      (cause: unknown) => {
        // 发现失败不留一条半成品活物：下一次 `open` 重来一次
        this.live.delete(id);
        throw cause;
      },
    );
    this.live.set(id, opened);
    return opened;
  }

  /**
   * 删一个项目：它名下的会话逐段走同一条删除路径（`Sessions.delete`），最后才删项目行。
   * 磁盘上那个目录一个字节都不碰：项目行说的是「哪个目录被当成一个项目」，删掉行不等于删目录 ——
   * 那里面是用户的东西。
   * 项目不存在也算成功，三个计数都是 0。
   * 这里会出什么错：只删项目行，指望库的外键把会话带下去 —— `messages` 与 `inbox` 没有外键，
   * 那几行会留成孤儿；或者自己另写一份会话删除，两处对「先杀活物再划账」的顺序迟早不一样。
   */
  async remove(id: string): Promise<RemovedWorkspace> {
    let sessions = 0;
    let messages = 0;
    let inbox = 0;
    for (const row of this.app.store.sessions.listByWorkspace(id)) {
      const removed = await this.app.sessions.delete(row.id);
      sessions += removed.sessions;
      messages += removed.messages;
      inbox += removed.inbox;
    }
    this.app.store.workspaces.delete(id);
    // 项目没了，它那个活物也不该留着：下一次同名目录被认回来时是另一段
    this.live.delete(id);
    return { sessions, messages, inbox };
  }
}
