import { randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import { basename, resolve } from "node:path";

import type { App } from "../../app/App.js";
import { emitFact } from "../../app/events.js";
import { HostError } from "../../app/errors.js";
import type { WorkspaceRow } from "./records.js";
import { Workspace } from "./Workspace.js";

export type WorkspacesDeps = Pick<
  App,
  "store" | "sessions" | "sources" | "has" | "workspaces" | "events" | "clock" | "log" | "settings"
>;

export interface RemovedWorkspace {
  readonly sessions: string[];
  readonly messages: number;
  readonly inbox: number;
}

export class Workspaces {
  private readonly live = new Map<string, Promise<Workspace>>();

  constructor(private readonly app: WorkspacesDeps) {}

  row(id: string): WorkspaceRow | undefined {
    return this.app.store.workspaces.get(id);
  }

  list(): WorkspaceRow[] {
    return this.app.store.workspaces.list();
  }

  ensure(cwd: string, name?: string): WorkspaceRow {
    const absolute = resolve(cwd);
    const stat = statSync(absolute, { throwIfNoEntry: false });
    if (stat === undefined || !stat.isDirectory()) {
      throw new HostError(
        "invalid-params",
        "cwd-not-directory",
        `无法创建项目：提供的路径「${absolute}」不是现有目录`,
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

    emitFact(this.app.events, { name: "workspace.created", workspaceId: row.id, cwd: row.cwd });
    return row;
  }

  get(id: string): Promise<Workspace> | undefined {
    return this.live.get(id);
  }

  rename(id: string, name: string): WorkspaceRow {
    const row = this.row(id);
    if (row === undefined) {
      throw new HostError(
        "not-found",
        "workspace-missing",
        `无法重命名项目「${id}」：存储中没有该记录`,
        { entity: "workspace", workspaceId: id },
      );
    }
    const next: WorkspaceRow = { ...row, name };
    this.app.store.workspaces.put(next);
    return next;
  }

  open(id: string): Promise<Workspace> {
    const existing = this.live.get(id);
    if (existing !== undefined) return existing;
    if (this.row(id) === undefined) {
      throw new HostError(
        "not-found",
        "workspace-missing",
        `无法打开项目「${id}」：存储中没有该记录`,
        {
          entity: "workspace",
          workspaceId: id,
        },
      );
    }
    const workspace = new Workspace(this.app, id);
    const opened = workspace.discover().then(
      () => workspace,
      (cause: unknown) => {
        this.live.delete(id);
        throw cause;
      },
    );
    this.live.set(id, opened);
    return opened;
  }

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

    this.live.delete(id);

    if (cwd !== undefined) this.app.settings.forgetProject(cwd);

    emitFact(this.app.events, {
      name: "workspace.removed",
      workspaceId: id,
      sessions: sessions.length,
    });
    return { sessions, messages, inbox };
  }
}
