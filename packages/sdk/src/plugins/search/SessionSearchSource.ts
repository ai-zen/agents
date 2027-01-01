import type { Tool } from "@ai-zen/agents-core";

import { pickTools, type Candidates, type Source } from "../workspace/Sources.js";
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
    return pickTools(this.list, ctx.names);
  }

  private get list(): readonly Tool[] {
    this.instances ??= createSessionSearchTools(this.app);
    return this.instances;
  }
}
