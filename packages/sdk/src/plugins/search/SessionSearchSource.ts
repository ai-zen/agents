import type { Tool } from "@ai-zen/agents-core";

import type { Candidates, Source } from "../workspace/Sources.js";
import { createSessionSearchTools, type SessionSearchDeps } from "./sessionSearchTools.js";

export class SessionSearchSource implements Source {
  readonly id = "session-search";
  private instances: readonly Tool[] | undefined;

  constructor(private readonly app: SessionSearchDeps) {}

  async discover(): Promise<void> {}

  candidates(): Candidates {
    return this.list.map((tool) => ({
      name: tool.name,
      dimension: "tools",
      tool,
      requires: "sessions",
    }));
  }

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
    this.instances ??= createSessionSearchTools(this.app);
    return this.instances;
  }
}
