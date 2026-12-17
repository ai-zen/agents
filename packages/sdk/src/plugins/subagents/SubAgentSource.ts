/**
 * `subagents` 来源：盘上有哪些可被委派的子代理，装成哪些工具。
 *
 * 两个目录，近的在前（旧版同一张表，`reference/agents/packages/host/src/modules/config/discovery.ts:106-126`）：
 *
 * 1. `<项目>/.agents/sub-agents` —— 这一份跟着项目走，同名时以它为准
 * 2. `<数据根>/sub-agents` —— 数据根那一层（`config.agents.*` 写的就是这一层）
 *
 * 数据根那一层读两个地方：`sub-agents/`（子代理本来的住处，这一层自己读盘）与 `agents/`（定义表那一层 ——
 * 一份带 `function` 的定义写在哪儿都该是一把工具，而 `config.agents.*` 写的正是 `agents/`）。后一个目录
 * **不由这里读盘**：它已经是 `app.definitions` 读进来的那一份，这一层按 `function` 那一格从那里认
 * （判据只有 `subAgentOf` 一处）。
 *
 * 定义表 `app.definitions` 不掺前面那一趟：它是「用哪条助手」，子代理是「模型手上多了哪把工具」，
 * 两件事的回答不一样；`agents/` 那一个目录只有它读盘，本层只借它交出来的文档。旧版 `agents/` 不是
 * 子代理的来源（`reference/agents/packages/host/src/modules/config/discovery.ts:100-104`：那些层里
 * 只有 `sub-agents`），这一格的读者是新树里「`config.agents.*` 写出来的定义也能当工具」那件事带来的。
 *
 * 候选按**工具名**（`function.name`，模型看到的那一个）去重，不是按文件名：两层的文件可以叫同一个
 * 名字，而模型手上不能有两把同名工具。
 *
 * 这里会出什么错：在 `candidates` 里把工具造出来。装配会把每一个候选都问一遍（被权限拒掉的也问），
 * 而造一把工具要读装配、造执行体 —— 那是 `instantiate` 的事。
 */
import { join } from "node:path";

import type { ModelDeclaration, Tool } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import { subAgentOf, type SubAgent } from "./SubAgent.js";
import { subAgentTool } from "./SubAgentTool.js";
import type { Candidates, Source } from "../../workspace/Sources.js";
import { scanSubAgentDir } from "./discover.js";

/**
 * 这个来源要整个根：造一把工具要装配（`sources`）、要模型（`config`）、要素材出网那一套（`assets`），
 * 而这些只有在真造的时候才知道要不要用。收窄成几格只是把同样的依赖换个写法 —— 少一格就得在这里
 * 编一个「永远用不到」的分支。
 */
export type SubAgentDeps = App;

/** 一台宿主一份：它在 `App` 构造里登记一次，排在 MCP 之后 */
export function subAgentSource(app: SubAgentDeps): Source {
  return new SubAgentSource(app);
}

class SubAgentSource implements Source {
  readonly id = "subagents";
  /** 每个目录发现出来的几条：同一个目录发现一次，第二次不再读盘 */
  private readonly found = new Map<string, readonly SubAgent[]>();
  /**
   * 这台机器上看得到的那几条（近的赢）。
   *
   * 数据根那一层与项目无关，所以它只算一次；项目那一层每次装配按 `cwd` 取（同一个目录读一次）。
   * 两层的合并结果放在发现那一趟的末尾，`candidates` 与 `instantiate` 都读这一份 —— 它们各算一遍
   * 的话，两处迟早会对同一个名字给出不同答案。
   */
  private visible: readonly SubAgent[] = [];
  /** 数据根那一层读出来的那几条：只读一次，`forget(cwd)` 时整份作废 */
  private rootLayer: readonly SubAgent[] | undefined;
  /**
   * 上一趟点过名的未知格，按文件（`definition/fields.ts` 的 `reportUnknownFields`）：同一个文件的同一
   * 个格只说一次。`forget(cwd)` 把两份缓存作废之后会重扫一遍，不记着它就会每一次 `workspace.reload`
   * 都说一句（§18.3「一句刷满屏」）。
   */
  private readonly unknownSaid = new Map<string, ReadonlySet<string>>();

  constructor(private readonly app: SubAgentDeps) {}

  async discover(cwd: string): Promise<void> {
    const fromProject = await this.projectLayer(cwd);
    const byName = new Map<string, SubAgent>();
    // 近的先进：项目那一层赢过数据根那一层
    for (const sub of [...fromProject, ...(await this.dataRootLayer())]) {
      if (!byName.has(sub.function.name)) byName.set(sub.function.name, sub);
    }
    this.visible = [...byName.values()];
  }

  /** 只有 `workspace.reload` 调它：下一次 `discover(cwd)` 重扫项目那一层 */
  forget(cwd: string): void {
    this.found.delete(cwd);
    this.rootLayer = undefined;
  }

  candidates(): Candidates {
    return this.visible.map((sub) => ({
      name: sub.function.name,
      dimension: "subagents" as const,
      tool: () => subAgentTool(this.app, sub),
    }));
  }

  /**
   * 造放行过的那几把。每一条子代理各是一把工具（与技能的「一把入口收多个名字」不同）：
   * 模型看到的工具名就是 `function.name`，被禁掉的那一条根本不出现在清单里。
   */
  instantiate(ctx: { names: readonly string[]; model: ModelDeclaration }): readonly Tool[] {
    const allowed = new Set(ctx.names);
    return this.visible
      .filter((sub) => allowed.has(sub.function.name))
      .map((sub) => subAgentTool(this.app, sub));
  }

  /**
   * 数据根那一层：`sub-agents/` 那一个目录读一次盘并缓存，`agents/` 那一层每次都从定义表现取。
   *
   * 两个目录的缓存不同寿命，那正是它们的不同：`sub-agents/` 只由盘上的文件决定（`workspace.reload`
   * 通过 `forget(cwd)` 把它作废）；`agents/` 那一份是定义表的当前事实，已经读好了 ——每一趟都从它
   * 现取，所以 `config.agents.write` 之后下一趟装配就能看见那条带 `function` 的定义（按目录缓存的话，
   * 要等一次 `workspace.reload` 才看见）。
   */
  private async dataRootLayer(): Promise<readonly SubAgent[]> {
    // 这一层扫的是这一代自己的目录（`<数据根>/v2/sub-agents`，`paths.subAgentsDir`），所以按 `own` 那一档
    // 判 `version`；项目那一层（`<cwd>/.agents/sub-agents`，两代共用）按 `shared` 那一档
    // （`plugins/subagents/discover.ts` 的文件头写了那两档）
    const cached = this.rootLayer;
    const fromDir =
      cached ??
      (await scanSubAgentDir(
        [this.app.paths.subAgentsDir],
        this.app.rows.claims("definition"),
        this.app.log,
        "own",
        this.unknownSaid,
      ));
    if (cached === undefined) this.rootLayer = fromDir;
    return [...fromDir, ...this.fromDefinitions()];
  }

  /**
   * `agents/` 里那几份带 `function` 的定义：读的是定义表交出来的文档（那一层已经读过盘了），
   * 认不认得出子代理只看 `subAgentOf`（`function` 那一格）。
   * 文件路径只用来造句（那一格读不懂时的日志），这里不再读一遍盘。
   */
  private fromDefinitions(): readonly SubAgent[] {
    const subs: SubAgent[] = [];
    // 认领表与定义表共用一张：同一份文件在两个读口上折出来必须是同一份（`definition/records.ts`）
    const claims = this.app.rows.claims("definition");
    for (const entry of this.app.definitions.documentEntries()) {
      const sub = subAgentOf(
        entry.document,
        join(this.app.paths.agentsDir, `${entry.id}.json`),
        this.app.log,
        claims,
      );
      if (sub !== null) subs.push(sub);
    }
    return subs;
  }

  /** 项目那一层：直接读 `<cwd>/.agents/sub-agents`（它们不在定义表里，也不该被 `config.agents.*` 管） */
  private async projectLayer(cwd: string): Promise<readonly SubAgent[]> {
    const cached = this.found.get(cwd);
    if (cached !== undefined) return cached;
    const subs = await scanSubAgentDir(
      subAgentDirs(cwd),
      this.app.rows.claims("definition"),
      this.app.log,
      "shared",
      this.unknownSaid,
    );
    this.found.set(cwd, subs);
    return subs;
  }
}

/**
 * 项目那一层的那几个目录，近的在前。
 *
 * `.ai-zen/sub-agents` 不在这一张表里：`.ai-zen` 是宿主自己的目录，给技能用（技能那一层有它）。
 * 子代理与用户工具的约定目录在 `.agents` 下 —— 那一层是几个工具共用的，与本宿主的私有目录不是
 * 一回事（旧版同一张表）。
 */
function subAgentDirs(cwd: string): readonly string[] {
  return [join(cwd, ".agents", "sub-agents")];
}
