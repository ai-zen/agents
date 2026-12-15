/**
 * `skills` 来源：盘上那几个技能目录里有什么就报什么，装出来的是两把入口工具 —— `load_skill`
 * （把正文装进这一段上下文、由模型自己干）与 `call_skill_sub_agent`（把一件活整件交给某个技能，
 * 由它带自己那份上下文跑完、只交回结果）。
 *
 * 三段各做一件事：`discover` 读盘（四层目录，近的在前）；`candidates` 报候选 —— **每个技能一条**
 * （名字是目录名、维度是 `skills`）**加两条入口工具**（维度都是 `tools`，名字是 `load_skill` 与
 * `call_skill_sub_agent`；后一条只在盘上有支持派活的技能时才报），三条都不造工具；`instantiate` 把
 * 放行过的那几个技能名交进那两把工具。十个技能也只多这两把工具：技能不占工具清单的位置。
 *
 * 那两把为什么要占 `tools` 维的名字：**「拒绝即切断披露通道」**。被禁的技能名不进它们的枚举就够了，
 * 而「连这把工具也不给」是另一件事 —— 客户端写 `deny: { tools: ["load_skill"] }` 要的正是后者。所以
 * 工具存不存在看的是那个名字放行没有，与「放了几个技能」无关（一个技能都没放行时，`load_skill`
 * 照样在，只是枚举是空的）。
 *
 * 两把各自判各自的：禁了 `load_skill` 不该连带禁掉委派，反过来也一样 —— 旧版 `instantiate` 里就是
 * 两个独立的条件（`reference/agents/packages/sdk/src/scope/plugins/skills/SkillsScopePlugin.ts:56-64`）。
 * 两把之间还有一处不对称：一个技能都没放行时 `load_skill` 照样在（枚举为空，它能说的那句话是「技能
 * 还不存在」），而一个支持派活的技能都没剩下时委派那把不造（同文件 `:60-63`）—— 枚举为空的委派工具
 * 只够让模型白点一次。候选那一侧跟着同一条：盘上没有支持派活的技能时，那个名字根本不报。
 *
 * 同一件事只有一个答案：候选只报不筛，`allowed` 里写着谁，谁才出现 —— 「被拒的东西对模型完全
 * 不可见」因此只有一处实现。
 *
 * 这里会出什么错：在 `candidates` 里把工具造出来。装配会把**没放行的**候选也造一遍，那一把工具的
 * 枚举里于是带着几个被禁的名字，而界面上看不出是谁装进去的。
 */
import { join } from "node:path";

import type { ModelDeclaration, Tool } from "@ai-zen/agents-core";

import type { App, Paths } from "../../app/App.js";
import { DENY_ALL, type Permissions } from "../../definition/Permissions.js";
import type { Candidates, Source } from "../../workspace/Sources.js";
import { CALL_SKILL_SUB_AGENT_TOOL, callSkillSubAgentTool } from "./CallSkillSubAgentTool.js";
import { LoadSkillTool, LOAD_SKILL_TOOL } from "./LoadSkillTool.js";
import { type SkillInfo, discoverSkills } from "./discover.js";

/**
 * 这个来源要整个根：造委派那把工具要装配（`sources` / `has`）、要中断策略（`config`）、要素材出网
 * 那一套（`assets`），而这些只有真造的时候才知道要不要用 —— 收窄成几格只是把同样的依赖换个写法
 * （与 `subagents/SubAgentSource.ts` 那一格同一句理由）。
 */
export type SkillDeps = App;

/** 一台宿主一份：它在 `App` 构造里登记一次 */
export function skillSource(app: SkillDeps): Source {
  return new SkillSource(app);
}

class SkillSource implements Source {
  readonly id = "skills";
  /** 每个目录发现出来的那几份技能：同一个目录发现一次，第二次不再读盘 */
  private readonly skills = new Map<string, readonly SkillInfo[]>();

  constructor(private readonly app: SkillDeps) {}

  async discover(cwd: string): Promise<void> {
    if (this.skills.has(cwd)) return;
    this.skills.set(cwd, await discoverSkills(skillDirs(cwd, this.app.paths), this.app.log));
  }

  /**
   * 忘掉这个目录那一份：下一次 `discover(cwd)` 会重扫四层。
   *
   * 只有 `workspace.reload` 调它（每次装配都重扫盘是不付的代价，所以这里留一格缓存）；
   * 装配那一侧永远不调，这一点由 `Sources.forget` 的注释与 `Assembly` 不碰来源决定。
   * 停在半路的那一趟不算数：`discover` 只有整趟读完才落表，`delete` 之后失败的一趟不会留下半份。
   */
  forget(cwd: string): void {
    this.skills.delete(cwd);
  }

  /**
   * 只报候选，三类：
   *
   * - 每个技能一条，维度 `skills`，名字是目录名；
   * - 入口工具两条，维度都是 `tools`，名字是 `load_skill` 与 `call_skill_sub_agent`（后一条要盘上
   *   真有支持派活的技能才报，理由见下面那一处）。
   *
   * 三类都不造工具（装配会把没放行的候选也造一遍）。候选上那一格 `tool` 因此只能是工厂，而且装配
   * 从不调它们：那两把真工具要读盘之后的放行名单，只能在 `instantiate` 里造。技能那几条的工厂只
   * 放行它自己那一个；两把入口工具那两条给一个枚举为空、权限一个都不放的 —— 万一有人真调了，它也
   * 不会把没放行的技能列出去，更不会替它装出一个比这次装配更宽的上下文。
   */
  candidates(ctx: { cwd: string }): Candidates {
    // 三类候选都从这一份发现结果来：报几次、报哪几条，只由盘上那几份 `SKILL.md` 决定
    const found = this.listIn(ctx.cwd);
    return [
      ...found.map((skill) => ({
        name: skill.id,
        dimension: "skills" as const,
        tool: () => new LoadSkillTool([skill]),
      })),
      {
        name: LOAD_SKILL_TOOL,
        dimension: "tools" as const,
        tool: () => new LoadSkillTool([]),
      },
      // 盘上一份标了支持派活的技能都没有时，这一条候选根本不报：`instantiate` 那一侧也不造它，
      // 报了就是一个「说放行了、没人装上」的名字。`load_skill` 那条不一样 —— 它总有一把（枚举空
      // 也照样在，「技能还不存在」是它能说的一句话）
      ...(found.some((skill) => skill.subAgent)
        ? [
            {
              name: CALL_SKILL_SUB_AGENT_TOOL,
              dimension: "tools" as const,
              tool: () => callSkillSubAgentTool(this.app, [], DENY_ALL),
            },
          ]
        : []),
    ];
  }

  /**
   * 造入口工具。两个名单各管一件事：
   *
   * - **技能**（`skills` 维的名字）：`ctx.names` 里那几个技能就是它们的枚举与白名单；
   * - **工具自己**（`tools` 维的那两个名字）：`ctx.names` 里有哪一个才造哪一把 —— 没有它，客户端把
   *   那一条披露通道关掉了（旧版同一口径：`filtered.tools` 里没有那个名字就不注册）。两把之间没有
   *   连带关系，一条一条判。
   *
   * 技能一个都没放行而 `load_skill` 放行时，照造一把枚举为空的：模型看得见这把工具、点不出任何
   * 技能，那句话是「技能还不存在」而不是「你没有这个能力」。委派那把不同：一个支持派活的技能都没
   * 放行时它不造（旧版同一条，理由见文件头）。
   */
  instantiate(ctx: {
    cwd: string;
    model: ModelDeclaration;
    allowed: Permissions;
    names: readonly string[];
  }): readonly Tool[] {
    const byId = new Map(this.listIn(ctx.cwd).map((skill) => [skill.id, skill]));
    const chosen: SkillInfo[] = [];
    for (const name of ctx.names) {
      const skill = byId.get(name);
      if (skill !== undefined) chosen.push(skill);
    }

    const tools: Tool[] = [];
    if (ctx.names.includes(LOAD_SKILL_TOOL)) tools.push(new LoadSkillTool(chosen));
    if (ctx.names.includes(CALL_SKILL_SUB_AGENT_TOOL) && chosen.some((skill) => skill.subAgent)) {
      // 交进去的是父这一趟那四维放行名单：子执行体照它再装配一遍，不比父宽也不比父窄
      tools.push(callSkillSubAgentTool(this.app, chosen, ctx.allowed));
    }
    return tools;
  }

  private listIn(cwd: string): readonly SkillInfo[] {
    return this.skills.get(cwd) ?? [];
  }
}

/**
 * 四层技能目录，由近及远（旧版 `host/src/modules/config/discovery.ts:106-126` 的同一张表）：
 *
 * 1. `<项目>/.ai-zen/skills` —— 本运行时自己的目录，同名时以它为准
 * 2. `<项目>/.agents/skills` —— 与别的工具共用的约定目录
 * 3. `<数据根>/v2/skills`（`paths.generationDir`，这一代自己的那一层）
 * 4. `<用户主目录>/.agents/skills` —— 用户级
 *
 * 交给 `discoverSkills` 的次序就是优先级：先到先得，近层那一份说了算。
 *
 * 项目那两层跨版本共享：那一层跟着代码一起被审阅、被提交（PRD `03-legacy:76`），形状由 `SKILL.md`
 * 这一套定的，不由我们。这一代对它们一个字节都不动（`app/generation.ts`：`skills/` 不加也不判
 * `version`）。
 */
export function skillDirs(cwd: string, paths: Paths): readonly string[] {
  const dirs = [
    join(cwd, ".ai-zen", "skills"),
    join(cwd, ".agents", "skills"),
    join(paths.generationDir, "skills"),
  ];
  // 型上 `homeDir` 一定有；但仓里几个不参与类型检查的 `.mjs` 探针还在按五格字面量造 `Paths`。
  // 少了这一格就当作「这台宿主没有用户级那一层」，前三层照旧读 —— 而不是让整趟发现抛错
  const home: string | undefined = paths.homeDir;
  if (home !== undefined && home !== "") dirs.push(join(home, ".agents", "skills"));
  return dirs;
}
