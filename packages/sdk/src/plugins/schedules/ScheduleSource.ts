import type { Tool } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import type { Candidates, Source } from "../workspace/Sources.js";
import { createScheduleTools } from "./scheduleTools.js";

export type ScheduleSourceDeps = Pick<App, "schedules" | "sessions" | "agents">;

export class ScheduleSource implements Source {
  readonly id = "schedules";
  private instances: readonly Tool[] | undefined;

  constructor(private readonly app: ScheduleSourceDeps) {}

  async discover(): Promise<void> {}

  candidates(): Candidates {
    return this.list.map((tool) => ({
      name: tool.name,
      dimension: "tools",
      tool,
      requires: "schedules",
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
    this.instances ??= createScheduleTools(this.app);
    return this.instances;
  }
}
