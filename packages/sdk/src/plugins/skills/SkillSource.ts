/**
 * `skills` 来源：盘上那几个技能目录里有什么就报什么，装出来的是一把入口工具 `load_skill`
 * （把正文装进这一段上下文、由模型自己干）。
 *
 * 三段各做一件事：`discover` 读盘（四层目录，近的在前）；`candidates` 报候选 —— **每个技能一条**
 * （名字是目录名、维度是 `skills`）**加一条入口工具**（维度是 `tools`，名字是 `load_skill`），两条都
 * 不造工具；`instantiate` 把放行过的那几个技能名交进那把工具。十个技能也只多这一把工具：技能不占
 * 工具清单的位置。
 *
 * 那把工具为什么要占 `tools` 维的名字：**「拒绝即切断披露通道」**。被禁的技能名不进它的枚举就够了，
 * 而「连这把工具也不给」是另一件事 —— 客户端写 `deny: { tools: ["load_skill"] }` 要的正是后者。所以
 * 工具存不存在看的是那个名字放行没有，与「放了几个技能」无关（一个技能都没放行时，`load_skill`
 * 照样在，只是枚举是空的，它能说的那句话是「技能还不存在」）。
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
import type { Permissions } from "../../modules/definition/Permissions.js";
import type { Candidates, Source } from "../../modules/workspace/Sources.js";
import { LoadSkillTool, LOAD_SKILL_TOOL } from "./LoadSkillTool.js";
import { type SkillInfo, discoverSkills } from "./discover.js";

/** 这一域只读盘与记一句：技能目录从 `paths` 来、发现结果的合规问题写进 `log` */
export type SkillDeps = Pick<App, "paths" | "log">;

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
   * 只报候选，两类：
   *
   * - 每个技能一条，维度 `skills`，名字是目录名；
   * - 入口工具一条，维度 `tools`，名字是 `load_skill`。
   *
   * 两类都不造工具（装配会把没放行的候选也造一遍）。候选上那一格 `tool` 因此只能是工厂，而且装配
   * 从不调它们：那把真工具要读盘之后的放行名单，只能在 `instantiate` 里造。技能那几条的工厂只
   * 放行它自己那一个；入口工具那一条给一个枚举为空、权限一个都不放的 —— 万一有人真调了，它也不会
   * 把没放行的技能列出去，更不会替它装出一个比这次装配更宽的上下文。
   */
  candidates(ctx: { cwd: string }): Candidates {
    // 候选都从这一份发现结果来：报几次、报哪几条，只由盘上那几份 `SKILL.md` 决定
    return [
      ...this.listIn(ctx.cwd).map((skill) => ({
        name: skill.id,
        dimension: "skills" as const,
        tool: () => new LoadSkillTool([skill]),
      })),
      {
        name: LOAD_SKILL_TOOL,
        dimension: "tools" as const,
        tool: () => new LoadSkillTool([]),
      },
    ];
  }

  /**
   * 造入口工具。两个名单各管一件事：
   *
   * - **技能**（`skills` 维的名字）：`ctx.names` 里那几个技能就是它的枚举与白名单；
   * - **工具自己**（`tools` 维的那一个名字）：`ctx.names` 里有它才造它 —— 没有它，客户端把
   *   那一条披露通道关掉了（旧版同一口径：`filtered.tools` 里没有那个名字就不注册）。
   *
   * 技能一个都没放行而 `load_skill` 放行时，照造一把枚举为空的：模型看得见这把工具、点不出任何
   * 技能，那句话是「技能还不存在」而不是「你没有这个能力」。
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
