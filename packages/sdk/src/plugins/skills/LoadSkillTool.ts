import { readdir } from "node:fs/promises";

import type { AgentNS, Tool, ToolCallContext } from "@ai-zen/agents-core";

import { objectArg, stringArg } from "../builtin-tools/args.js";
import type { SkillInfo } from "./discover.js";

export const LOAD_SKILL_TOOL = "load_skill";

const DESCRIPTION =
  "Load the full guidance document of a Skill. A Skill is pre-authored expert guidance that is " +
  "expanded into the context once loaded.";

export class LoadSkillTool implements Tool {
  readonly name = LOAD_SKILL_TOOL;
  readonly description = DESCRIPTION;
  readonly parameters: AgentNS.ToolParameters;

  private readonly byId: ReadonlyMap<string, SkillInfo>;

  constructor(skills: readonly SkillInfo[]) {
    this.byId = new Map(skills.map((skill) => [skill.id, skill]));
    this.parameters = {
      type: "object",
      properties: {
        name: {
          type: "string",
          description: nameDescription(skills),

          ...(skills.length === 0 ? {} : { enum: skills.map((skill) => skill.id) }),
        },
      },
      required: ["name"],
      additionalProperties: false,
    };
  }

  async call(input: unknown, ctx: ToolCallContext): Promise<string> {

    void ctx;
    const args = objectArg(input);
    if (typeof args === "string") return args;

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

function nameDescription(skills: readonly SkillInfo[]): string {
  const list = skills
    .map(
      (skill) =>
        `  - ${skill.id}: ${skill.description === "" ? "No description" : skill.description}`,
    )
    .join("\n");
  return `Select a Skill\n\nSkill descriptions:\n${list === "" ? "  No Skills available" : list}`;
}

async function fileList(dirPath: string): Promise<string> {
  try {
    const entries = await readdir(dirPath, { withFileTypes: true });

    return entries
      .sort((left, right) => left.name.localeCompare(right.name))
      .map((entry) => `  - ${entry.name}${entry.isDirectory() ? "/" : ""}`)
      .join("\n");
  } catch {
    return "";
  }
}
