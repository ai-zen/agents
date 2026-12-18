import { randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import { basename, resolve } from "node:path";

import type { App } from "../../app/App.js";
import { emitFact } from "../../app/events.js";
import { HostError } from "../../link/hostError.js";
import type { WorkspaceRow } from "./records.js";
import { Workspace } from "./Workspace.js";

/**
 * 项目那一对表：行永远在，活物有人在用才有。
 *
 * 活物由 `open` 造：第一次要它的时候把这个目录发现一遍，同一段只造一份。
 * 这里会出什么错：两处各造一个活物，同一个目录被发现两遍，两个活物手上的候选也不是同一份。
 */
export type WorkspacesDeps = Pick<
  App,
  "store" | "sessions" | "sources" | "has" | "workspaces" | "events" | "clock" | "log" | "settings"
>;

/**
 * 删一个项目连带没掉的东西：**被连带删掉的会话 id 清单**（旧版 `workspace.ts:84-86` 就只回这一格），
 * 外加本仓那两个计数 —— 消息几条、排队几条。
 * `sessions` 是 id 清单而不是条数：客户端删之前手里那份 `session.list` 要能对上号，条数对得上而
 * 删掉的其实是另外几段时，两份答案都「没错」却互相指不到一起。
 */
export interface RemovedWorkspace {
  readonly sessions: string[];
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
   * 名字没给、或者给的是个空串，都取那个目录自己的名字：空名字的项目在列表里是一行看不见的
   * 东西，而「没给名字」与「给了个空串」在用户那里是同一件事。空白串照旧当名字用（旧版
   * `workspace.ts:37-39` 是裸 `z.string()`，一个字都不许在这一层被改写）。
   *
   * 认之前先看这个路径落在什么上面：路径不存在、或者是一个文件，同样能建出一行 —— 客户端拿着这一行
   * 的 cwd 去起执行，失败句子说的是「找不到目录」，与真正的原因（交上来的路径本身就不对）隔了一层。
   * 拒的那一句是 `invalid-params` / `cwd-not-directory`，句子里带的是归一之后的那个绝对路径。
   */
  ensure(cwd: string, name?: string): WorkspaceRow {
    const absolute = resolve(cwd);
    const stat = statSync(absolute, { throwIfNoEntry: false });
    if (stat === undefined || !stat.isDirectory()) {
      throw new HostError(
        "invalid-params",
        "cwd-not-directory",
        `建不了项目：交上来的路径「${absolute}」不是一个现成的目录`,
        { field: "cwd", value: cwd },
      );
    }
    const existing = this.app.store.workspaces.byCwd(absolute);
    if (existing !== undefined) return existing;
    const row: WorkspaceRow = {
      id: randomUUID(),
      cwd: absolute,
      name: name === undefined || name === "" ? basename(absolute) : name,
      createdAt: this.app.clock.now(),
    };
    this.app.store.workspaces.put(row);
    // 一条事实：多了一个项目。叫在入库之后（与 `Sessions.create` 那一处同一条次序）：听见这一声的
    // 人现读那一行，读到的是刚建好的那一份。已经认过的目录不报 —— 那一次没有多出任何东西
    emitFact(this.app.events, { name: "workspace.created", workspaceId: row.id, cwd: row.cwd });
    return row;
  }

  /** 活物可能不在；在的时候只造一份 */
  get(id: string): Promise<Workspace> | undefined {
    return this.live.get(id);
  }

  /**
   * 改名：只有名字这一格可改（旧版 `workspace.ts:72-78` 的 `rename`：「`cwd` 与 `createdAt`
   * 不在可改的事实里」）。写法照本仓 `Sessions.patch` 那个口径 —— 读一行、拼下一行、`put` 回来：
   * 一行的改写只有这一处算式，别处各拼一份就是第二个真相。
   *
   * 名字一个字都不改写（旧版 `WorkspaceService.update` 也是 `{ ...current, ...patch }`）：空名字
   * 与首尾空白是边界上那一格的事（`workspace.rename` 的 `name: z.string().min(1)`），到这一层
   * 已经是客户端给的那个值。
   *
   * 行不在就是 `not-found`：给一个不存在的项目改名等于凭空造一行名字。
   * 这里会出什么错：改名时顺手把 `cwd` 归一化一遍，或者把 `createdAt` 推成此刻 —— 前者会让同一个
   * 目录以两种写法各建一行，后者会让「这个项目是什么时候建的」这一格随一次改名被改写。
   */
  rename(id: string, name: string): WorkspaceRow {
    const row = this.row(id);
    if (row === undefined) {
      throw new HostError(
        "not-found",
        "workspace-missing",
        `项目「${id}」改不了名：库上没有这一行`,
        { entity: "workspace", workspaceId: id },
      );
    }
    const next: WorkspaceRow = { ...row, name };
    this.app.store.workspaces.put(next);
    return next;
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
      throw new HostError("not-found", "workspace-missing", `打不开项目「${id}」：库上没有这一行`, {
        entity: "workspace",
        workspaceId: id,
      });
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
   * 项目不存在也算成功：`sessions` 是空数组，两个计数都是 0。
   * `sessions` 那份 id 在动手之前取（`listByWorkspace` 那一趟）：删完再数就只能是 0 ——
   * 交回去的清单是「这一次没掉的是哪几段」，不是「现在还剩下几段」。
   * 这里会出什么错：只删项目行，指望库的外键把会话带下去 —— `messages` 与 `inbox` 没有外键，
   * 那几行会留成孤儿；或者自己另写一份会话删除，两处对「先杀活物再划账」的顺序迟早不一样。
   */
  async remove(id: string): Promise<RemovedWorkspace> {
    const cwd = this.row(id)?.cwd;
    const sessions = this.app.store.sessions.listByWorkspace(id).map((row) => row.id);
    let messages = 0;
    let inbox = 0;
    for (const sessionId of sessions) {
      const removed = await this.app.sessions.delete(sessionId);
      messages += removed.messages;
      inbox += removed.inbox;
    }
    this.app.store.workspaces.delete(id);
    // 项目没了，它那个活物也不该留着：下一次同名目录被认回来时是另一段
    this.live.delete(id);
    // 设置那一层也一样（`<项目>/.ai-zen/settings.json` 那一份）：盘上的文件不动，摘的只是这一台宿主
    // 手上的缓存 —— 同一个目录之后再被认成项目时重新读一遍
    if (cwd !== undefined) this.app.settings.forgetProject(cwd);
    // 一条事实：一个项目没了，连带没掉几段会话。叫在删之后：听见这一声的人再读 `row(id)` 得到的是
    // 「没有这一行」，而那几段会话各自已经报过 `session.removed`
    emitFact(this.app.events, {
      name: "workspace.removed",
      workspaceId: id,
      sessions: sessions.length,
    });
    return { sessions, messages, inbox };
  }
}
