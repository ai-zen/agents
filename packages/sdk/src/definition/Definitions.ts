/**
 * 定义域：数据根下 `agents/*.json` 每一份文件就是一条 Agent 定义。
 *
 * 启动读一次；这一笔不做热更新，盘上改了要重启宿主才看得见。读不出来、JSON 坏了的那一条跳过并
 * 记一句，不让一份坏文件把整台宿主拖死 —— 少一条定义，受影响的只是指名要它的那几个会话。
 * 这里会出什么错：把一条读坏的文件当成一条空定义放进表里，指名用它的会话于是悄悄落到全局默认，
 * 而用户以为自己绑的那一条生效了。
 */
import { readdir, readFile } from "node:fs/promises";
import { basename, join } from "node:path";

import type { App } from "../app/App.js";
import { asArray, asRecord, describe, textOf } from "../shared/document.js";
import { DENY_ALL, type Dimension, type PermissionNames, type Permissions } from "./Permissions.js";

export type DefinitionsDeps = Pick<App, "paths">;

/**
 * 一条定义里这一笔用得上的那几格：`id`、它绑的模型、以及它准不准用哪几样能力。
 * 提示词与阈值由各自的模块认领，不在这里收：收进来没人用，收错一格反而与模块那一份对不上。
 */
export interface AgentDefinition {
  readonly id: string;
  /** null 表示这一条定义没有绑定模型，解析往下一级（全局默认）走 */
  readonly modelId: string | null;
  /** 定义上那一格；没写就是 `DENY_ALL`（一个都不放行） */
  readonly permissions: Permissions;
}

export class Definitions {
  private rows = new Map<string, AgentDefinition>();

  constructor(private readonly app: DefinitionsDeps) {}

  /**
   * 读整个目录，整份替换上一次的那一份。目录不在时当作「这台宿主没有定义」，不是错：
   * 一份新建的数据根本来就没有 `agents/`。
   * 这里会出什么错：把目录读失败当成空目录，权限不对时定义会静默地一条都没有。
   */
  async load(): Promise<void> {
    const dir = this.app.paths.agentsDir;
    let names: string[];
    try {
      names = await readdir(dir);
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code === "ENOENT") return;
      throw cause;
    }

    const rows = new Map<string, AgentDefinition>();
    // 按文件名排一遍：同一份目录两次读进来给出同一个次序，`list()` 的结果因此可比
    for (const name of names.sort()) {
      if (!name.endsWith(".json")) continue;
      const definition = await readOne(join(dir, name));
      if (definition !== undefined) rows.set(definition.id, definition);
    }
    this.rows = rows;
  }

  get(id: string): AgentDefinition | undefined {
    return this.rows.get(id);
  }

  list(): AgentDefinition[] {
    return [...this.rows.values()];
  }
}

/**
 * 一份定义文件：读不出来就记一句并跳过。
 * 文件里少了 `id` 时用文件名顶上（文件名就是定义的名字，盘上那一份与 id 对不上的话，
 * 指名要它的人永远找不到它）。
 */
async function readOne(file: string): Promise<AgentDefinition | undefined> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(file, "utf8"));
  } catch (cause) {
    warn(`Cannot read agent definition "${file}": ${describe(cause)}`);
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    warn(`Cannot read agent definition "${file}": it is not a JSON object`);
    return undefined;
  }

  const raw = asRecord(parsed);
  const id = textOf(raw.id) ?? basename(file, ".json");
  return {
    id,
    modelId: textOf(raw.modelId) ?? null,
    permissions: permissionsOf(raw.permissions, `${file}`),
  };
}

/**
 * 定义上那一格：`allow` 或 `deny` 二选一。两列同现是错文档 —— 报一句，并按一个都不放行处理
 * （写错的那份权限不能变成一次放行）；一格都没有也是 `DENY_ALL`。
 * 这里会出什么错：把缺席当成全部放行，一份没写权限的定义把宿主上所有能力都摊给了模型。
 */
function permissionsOf(value: unknown, where: string): Permissions {
  const given = asRecord(value);
  const allow = given.allow === undefined ? undefined : namesOf(given.allow);
  const deny = given.deny === undefined ? undefined : namesOf(given.deny);
  if (allow !== undefined && deny !== undefined) {
    warn(
      `Cannot read the permissions of "${where}": allow and deny are both present, nothing is allowed`,
    );
    return DENY_ALL;
  }
  if (allow !== undefined) return { allow };
  if (deny !== undefined) return { deny };
  return DENY_ALL;
}

/** 四维各取那一格；某一维没写就是空数组，那一维什么都不放行 */
function namesOf(value: unknown): PermissionNames {
  const raw = asRecord(value);
  const names = {} as Record<Dimension, readonly string[]>;
  for (const dimension of ["tools", "skills", "subagents", "mcps"] as const) {
    names[dimension] = asArray(raw[dimension]).filter(
      (name): name is string => typeof name === "string" && name !== "",
    );
  }
  return names;
}

/** 日志那一格还没搬进根：这一句直接写 stderr，宿主与命令行读的是同一处 */
function warn(line: string): void {
  process.stderr.write(`${line}\n`);
}
