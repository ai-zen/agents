/**
 * `async-tasks` 来源：两把后台工具（`async_exec` / `async_timeout`）。
 *
 * 它不是出厂工具那一档（`builtin/BuiltinSource.ts` 说的是「这台宿主装了哪些出厂工具」），而是这一颗
 * 插件装上之后才有的能力（`TRD.md` §9：没装它，这两把工具就不存在）。可用性那一格由工具自己声明
 * （两把都写着 `requires: "tasks"`）—— 这里一条判据都不写：模块不在，装配那一道就把它们报成
 * `missing-domain`，而不是等到模型调了才发现没有收件人。
 *
 * 两把都是无状态单例（`TRD.md` §8）：没有按目录的状态，目录每次调用由内核给
 * （`ToolCallContext.cwd`），一台宿主一份就够。于是这里不给工厂，直接交现成的实例 ——
 * 在 `candidates` 里现造一遍的话，一次装配会把没放行的那几个也造一次。
 */
import type { Tool } from "@ai-zen/agents-core";

import type { Candidates, Source } from "../../modules/workspace/Sources.js";
import { AsyncExecTool } from "./AsyncExecTool.js";
import { AsyncTimeoutTool } from "./AsyncTimeoutTool.js";
import type { AsyncTasks } from "./AsyncTasks.js";

/** 一台宿主一份：插件装上那一刻登记一次，实例在第一次被问到候选时才造 */
export function asyncTaskSource(tasks: AsyncTasks): Source {
  return new AsyncTaskSource(tasks);
}

class AsyncTaskSource implements Source {
  readonly id = "async-tasks";
  private instances: readonly Tool[] | undefined;

  constructor(private readonly tasks: AsyncTasks) {}

  /** 这一批是静态的：不连服务器、不读目录，发现这一步没有事可做 */
  async discover(): Promise<void> {}

  /** 只报候选，不问权限、不判形态：三道筛都在装配那一侧（`workspace/Assembly.ts`） */
  candidates(): Candidates {
    return this.list.map((tool) => ({ name: tool.name, dimension: "tools", tool }));
  }

  /** 只造过了三道筛的那几个，按 `names` 的次序交回 */
  instantiate(ctx: { readonly names: readonly string[] }): readonly Tool[] {
    const byName = new Map(this.list.map((tool) => [tool.name, tool]));
    const chosen: Tool[] = [];
    for (const name of ctx.names) {
      const tool = byName.get(name);
      if (tool !== undefined) chosen.push(tool);
    }
    return chosen;
  }

  private get list(): readonly Tool[] {
    this.instances ??= [new AsyncExecTool(this.tasks), new AsyncTimeoutTool(this.tasks)];
    return this.instances;
  }
}
