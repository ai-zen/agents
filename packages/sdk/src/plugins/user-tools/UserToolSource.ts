import { join } from "node:path";

import type { Tool } from "@ai-zen/agents-core";

import type { App, Paths } from "../../app/App.js";
import type { Candidates, Source } from "../../modules/workspace/Sources.js";
import { type UserToolFile, discoverUserTools } from "./discover.js";

export type UserToolDeps = Pick<App, "paths" | "clock" | "log" | "translator">;

export function userToolSource(app: UserToolDeps): Source {
  return new UserToolSource(app);
}

class UserToolSource implements Source {
  readonly id = "user-tools";

  private readonly tools = new Map<string, readonly UserToolFile[]>();

  constructor(private readonly app: UserToolDeps) {}

  async discover(cwd: string): Promise<void> {
    if (this.tools.has(cwd)) return;
    this.tools.set(
      cwd,
      await discoverUserTools(toolDirs(cwd, this.app.paths), {
        clock: this.app.clock,
        log: this.app.log,
        translator: this.app.translator.t,
      }),
    );
  }

  forget(cwd: string): void {
    this.tools.delete(cwd);
  }

  candidates(ctx: { cwd: string }): Candidates {
    return this.listIn(ctx.cwd).map((item) => ({
      name: item.tool.name,
      dimension: "tools" as const,
      tool: item.tool,
    }));
  }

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

function toolDirs(cwd: string, paths: Paths): readonly string[] {
  return [join(cwd, ".agents", "tools"), join(paths.generationDir, "tools")];
}
