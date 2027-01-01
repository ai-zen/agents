import type { Tool } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import { pickTools, type Candidates, type Source } from "../workspace/Sources.js";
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
    return pickTools(this.list, ctx.names);
  }

  private get list(): readonly Tool[] {
    this.instances ??= createScheduleTools(this.app);
    return this.instances;
  }
}
