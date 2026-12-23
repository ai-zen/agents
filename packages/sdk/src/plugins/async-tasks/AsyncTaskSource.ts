import type { Tool } from "@ai-zen/agents-core";

import type { Candidates, Source } from "../workspace/Sources.js";
import { AsyncCancelTool } from "./AsyncCancelTool.js";
import { AsyncExecTool } from "./AsyncExecTool.js";
import { AsyncTimeoutTool } from "./AsyncTimeoutTool.js";
import type { AsyncTasks } from "./AsyncTasks.js";

export function asyncTaskSource(tasks: AsyncTasks): Source {
  return new AsyncTaskSource(tasks);
}

class AsyncTaskSource implements Source {
  readonly id = "async-tasks";
  private instances: readonly Tool[] | undefined;

  constructor(private readonly tasks: AsyncTasks) {}

  async discover(): Promise<void> {}

  candidates(): Candidates {
    return this.list.map((tool) => ({ name: tool.name, dimension: "tools", tool }));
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
    this.instances ??= [
      new AsyncExecTool(this.tasks),
      new AsyncTimeoutTool(this.tasks),
      new AsyncCancelTool(this.tasks),
    ];
    return this.instances;
  }
}
