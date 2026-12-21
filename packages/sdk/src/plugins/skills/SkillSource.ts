import { join } from "node:path";

import type { ModelDeclaration, Tool } from "@ai-zen/agents-core";

import type { App, Paths } from "../../app/App.js";
import type { Permissions } from "../../modules/definition/Permissions.js";
import type { Candidates, Source } from "../../modules/workspace/Sources.js";
import { LoadSkillTool, LOAD_SKILL_TOOL } from "./LoadSkillTool.js";
import { type SkillInfo, discoverSkills } from "./discover.js";

export type SkillDeps = Pick<App, "paths" | "log" | "translator">;

export function skillSource(app: SkillDeps): Source {
  return new SkillSource(app);
}

class SkillSource implements Source {
  readonly id = "skills";

  private readonly skills = new Map<string, readonly SkillInfo[]>();

  constructor(private readonly app: SkillDeps) {}

  async discover(cwd: string): Promise<void> {
    if (this.skills.has(cwd)) return;
    this.skills.set(
      cwd,
      await discoverSkills(skillDirs(cwd, this.app.paths), this.app.log, this.app.translator.t),
    );
  }

  forget(cwd: string): void {
    this.skills.delete(cwd);
  }

  candidates(ctx: { cwd: string }): Candidates {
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

export function skillDirs(cwd: string, paths: Paths): readonly string[] {
  const dirs = [
    join(cwd, ".ai-zen", "skills"),
    join(cwd, ".agents", "skills"),
    join(paths.generationDir, "skills"),
  ];

  const home: string | undefined = paths.homeDir;
  if (home !== undefined && home !== "") dirs.push(join(home, ".agents", "skills"));
  return dirs;
}
