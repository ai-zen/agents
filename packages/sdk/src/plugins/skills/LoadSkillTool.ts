/**
 * `load_skill`：按需把一份技能的正文交进上下文 —— 技能不占工具清单的位置，模型先只看见这一把。
 *
 * 交回的不只是正文：还有这个技能目录的**绝对路径**与**目录里的文件清单**。正文里写「读
 * references/x.md」时，模型靠这两样知道该去哪个目录读；只回正文，它只能猜，猜错就读到一份别的文档。
 *
 * 这一把手上只有**放行过的那几个技能**（装配算出来的 `allowed.skills`，`instantiate` 交进来）：
 * 名单之外的名字在这里根本不存在，因此枚举里不列、说明里不提、点名也点不到。点名一个不在名单里
 * 的名字回一句「不在这里可用」并列出可用的那几个 —— 是被拒，不是不存在，也不是把宿主弄坏了。
 *
 * 这里会出什么错：把整份技能表抄进这个类的静态字段。一台宿主上几段会话各有各的权限，那样一份
 * 全局名单会让被禁的技能在某一段会话上重新出现。
 */
import { readdir } from "node:fs/promises";

import type { AgentNS, Tool, ToolCallContext } from "@ai-zen/agents-core";

import { objectArg, stringArg } from "../builtin-tools/args.js";
import type { SkillInfo } from "./discover.js";

/** 装配那一侧与这里用的是同一个字面量：名字写两处，改一处另一处就静默失效 */
export const LOAD_SKILL_TOOL = "load_skill";

/**
 * 入口工具的声明只有一句：它是什么。
 * 模型不认识「技能」这个词，得先知道这是一份别人预先写好的指导文档 —— 而不是一把要它填参数的工具。
 */
const DESCRIPTION =
  "Load the full guidance document of a Skill. A Skill is pre-authored expert guidance that is " +
  "expanded into the context once loaded.";

export class LoadSkillTool implements Tool {
  readonly name = LOAD_SKILL_TOOL;
  readonly description = DESCRIPTION;
  readonly parameters: AgentNS.ToolParameters;

  /** 放行过的那几个，按 id 查；顺序就是它们在参数描述里列出来的顺序 */
  private readonly byId: ReadonlyMap<string, SkillInfo>;

  constructor(skills: readonly SkillInfo[]) {
    this.byId = new Map(skills.map((skill) => [skill.id, skill]));
    this.parameters = {
      type: "object",
      properties: {
        name: {
          type: "string",
          description: nameDescription(skills),
          // 枚举就是放行名单：模型照着一个不在名单里的名字去猜这条路本来就不该开
          ...(skills.length === 0 ? {} : { enum: skills.map((skill) => skill.id) }),
        },
      },
      required: ["name"],
      additionalProperties: false,
    };
  }

  async call(input: unknown, ctx: ToolCallContext): Promise<string> {
    // 这一把不按目录取东西：`dirPath` 是发现那一刻的绝对路径，与 `ctx.cwd` 无关
    void ctx;
    const args = objectArg(input);
    if (typeof args === "string") return args;
    // `skill_id` 是旧版那个键：手写的调用还记得它，收下它免得两边对不上；模型那一侧只看得见 `name`
    const name = stringArg(args, "name") ?? stringArg(args, "skill_id");
    if (name === undefined) return 'load_skill expects "name" to be a string';

    const skill = this.byId.get(name);
    if (skill === undefined) {
      const available = [...this.byId.keys()];
      return `Skill "${name}" is not available here. Available Skills: ${available.join(", ") || "(none)"}`;
    }

    return [
      `Skill "${name}" loaded:`,
      ``,
      `Skill directory path: ${skill.dirPath}`,
      `Skill directory files:`,
      await fileList(skill.dirPath),
      ``,
      `--- Skill content starts ---`,
      skill.content,
    ].join("\n");
  }
}

/** 参数那一格的说明：可选哪几个、各自是干什么的（模型靠 `description` 决定读哪一个） */
function nameDescription(skills: readonly SkillInfo[]): string {
  const list = skills
    .map(
      (skill) =>
        `  - ${skill.id}: ${skill.description === "" ? "No description" : skill.description}`,
    )
    .join("\n");
  return `Select a Skill\n\nSkill descriptions:\n${list === "" ? "  No Skills available" : list}`;
}

/**
 * 目录里的文件清单（目录名带 `/`）。读不出来就空着：这一格是帮忙，不是加载的前提 ——
 * 正文已经在手上了，不能因为列目录失败就连正文一起不给。
 */
async function fileList(dirPath: string): Promise<string> {
  try {
    const entries = await readdir(dirPath, { withFileTypes: true });
    // 按名字排一遍：同一份目录两次给出同一个清单
    return entries
      .sort((left, right) => left.name.localeCompare(right.name))
      .map((entry) => `  - ${entry.name}${entry.isDirectory() ? "/" : ""}`)
      .join("\n");
  } catch {
    return "";
  }
}
