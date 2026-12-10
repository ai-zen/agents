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
import { asRecord, describe, textOf } from "../shared/document.js";

export type DefinitionsDeps = Pick<App, "paths">;

/**
 * 一条定义里这一笔用得上的那几格：`id` 与它绑的模型。
 * 提示词、权限、阈值都由各自的模块认领，不在这里收：收进来没人用，收错一格反而与模块那一份对不上。
 */
export interface AgentDefinition {
  readonly id: string;
  /** null 表示这一条定义没有绑定模型，解析往下一级（全局默认）走 */
  readonly modelId: string | null;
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
  return {
    id: textOf(raw.id) ?? basename(file, ".json"),
    modelId: textOf(raw.modelId) ?? null,
  };
}

/** 日志那一格还没搬进根：这一句直接写 stderr，宿主与命令行读的是同一处 */
function warn(line: string): void {
  process.stderr.write(`${line}\n`);
}
