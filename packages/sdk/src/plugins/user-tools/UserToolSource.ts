/**
 * `user-tools` 来源：盘上那两层 `tools/` 目录里有什么工具就报什么，一个文件一把工具。
 *
 * 三段各做一件事：`discover` 读盘并**把文件求得出来**（两层目录，近的在前；`import()` 是异步的，
 * 只能在这一步做）；`candidates` 报候选 —— **一个工具一条**，名字是工具自己导出的那个名字，维度是
 * `tools`（用户工具就是工具，按名字进 `tools` 维的候选名单，没有第二个维度）；`instantiate` 只把放行过
 * 的那几个名字交回去。
 *
 * 与技能那边不同，这里**名字与工具一一对应**：没有入口工具、没有清单，十几个用户工具就是模型面前的
 * 十几把工具。所以一个工具都没放行时，这个来源不贡献任何工具（技能那边仍会交回一把枚举为空的
 * `load_skill`，因为「把这条通道关掉」是另一件事）。
 *
 * 候选上带的是**求值出来的现成工具**而不是工厂：这个文件在 `discover` 里已经求过一次值，候选阶段再造
 * 一遍就是第二次 `import()`（第二次求值、第二次副作用）。装配从不调用候选上的工厂，所以这里两样都行；
 * 交给它现成的那一个，是老实说「它已经在那儿了」。
 *
 * 配置/目录值不往工具实例里抄：目录属于这个来源（每次发现现算），工具那一边拿到的目录永远是调用那一刻
 * 的 `ToolCallContext.cwd` —— 用户工具自己怎么用盘是它的事，我们不替它记。
 *
 * 这里会出什么错：把没放行的候选也造出来（`candidates` 里现 `import()`），一次装配会把**没放行**的文件
 * 也求了值 —— 那些文件的顶层代码因此跑了一遍，宿主根本不知道是谁跑的。
 */
import { join } from "node:path";

import type { Tool } from "@ai-zen/agents-core";

import type { App, Paths } from "../../app/App.js";
import type { Candidates, Source } from "../../modules/workspace/Sources.js";
import { type UserToolFile, discoverUserTools } from "./discover.js";

/**
 * 这个来源需要根上的那一格：`paths`（两层目录里远那一层 `<数据根>/tools` 在它身上）。
 * 它不声明 `requires`：`paths` 是根的构造参数，一台宿主不可能「没有它」—— 没有那一格造不出根。
 */
export type UserToolDeps = Pick<App, "paths" | "clock" | "log">;

/** 一台宿主一份：它在 `App` 构造里登记一次 */
export function userToolSource(app: UserToolDeps): Source {
  return new UserToolSource(app);
}

class UserToolSource implements Source {
  readonly id = "user-tools";
  /** 每个目录发现出来的那几个工具：同一个目录发现一次，第二次不再求值 */
  private readonly tools = new Map<string, readonly UserToolFile[]>();

  constructor(private readonly app: UserToolDeps) {}

  async discover(cwd: string): Promise<void> {
    if (this.tools.has(cwd)) return;
    this.tools.set(
      cwd,
      await discoverUserTools(toolDirs(cwd, this.app.paths), {
        clock: this.app.clock,
        log: this.app.log,
      }),
    );
  }

  /**
   * 忘掉这个目录那一份：下一次 `discover(cwd)` 会重扫两层目录。
   *
   * 只有 `workspace.reload` 调它；装配那一侧不调（每次装配都把用户文件求值一遍，那个代价不付）。
   *
   * 「重扫」对用户工具只到**重新 `import()`** 为止：ESM 按 URL 缓存模块，同一个路径第二次 import
   * 拿到的是已求值过的那个 namespace —— 文件里的字节改了，这里**不会**重新跑一遍它的顶层。
   * 那是 ESM 的事实，这一层不绕它（换 URL 就是换身份，工具的名字会跟着变）。
   */
  forget(cwd: string): void {
    this.tools.delete(cwd);
  }

  /** 只报候选：一个工具一条，维度 `tools`，名字是工具自己导出的那个名字 */
  candidates(ctx: { cwd: string }): Candidates {
    return this.listIn(ctx.cwd).map((item) => ({
      name: item.tool.name,
      dimension: "tools" as const,
      tool: item.tool,
    }));
  }

  /**
   * 只造放行过的那几个，按 `names` 的次序交回。
   * 放行名单之外的名字在这里根本不存在 —— 「被拒的东西对模型完全不可见」因此只有一处实现。
   */
  instantiate(ctx: { readonly cwd: string; readonly names: readonly string[] }): readonly Tool[] {
    const byName = new Map(this.listIn(ctx.cwd).map((item) => [item.tool.name, item.tool]));
    const chosen: Tool[] = [];
    for (const name of ctx.names) {
      const tool = byName.get(name);
      if (tool !== undefined) chosen.push(tool);
    }
    return chosen;
  }

  private listIn(cwd: string): readonly UserToolFile[] {
    return this.tools.get(cwd) ?? [];
  }
}

/**
 * 两层用户工具目录，由近及远（旧版 `host/src/modules/config/discovery.ts:106-126` 那张表里
 * `abilities` 含 `"tools"` 的两层）：
 *
 * 1. `<项目>/.agents/tools` —— 与别的工具共用的约定目录
 * 2. `<数据根>/v2/tools` —— 用户级（`paths.generationDir`，这一代自己的那一层）
 *
 * 另外两层没有工具：`<项目>/.ai-zen` 那一层只放 Skill，`<用户主目录>/.agents` 那一层也只放 Skill
 * （那张表的 `abilities` 写得很清楚）。所以这里不碰 `paths.homeDir`。
 */
function toolDirs(cwd: string, paths: Paths): readonly string[] {
  return [join(cwd, ".agents", "tools"), join(paths.generationDir, "tools")];
}
