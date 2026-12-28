import type { Tool } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import type { Candidates, Source } from "../workspace/Sources.js";
import { BatchEditTool } from "./BatchEditTool.js";
import { CwdTool } from "./CwdTool.js";
import { EditTool } from "./EditTool.js";
import { ExecTool } from "./ExecTool.js";
import { GenerateImageTool } from "./GenerateImageTool.js";
import { InspectFileTool } from "./InspectFileTool.js";
import { ReadTool } from "./ReadTool.js";
import { SpawnTool } from "./SpawnTool.js";
import { ViewImageTool } from "./ViewImageTool.js";
import { WriteTool } from "./WriteTool.js";

export type ToolDeps = Pick<App, "models" | "settings" | "assets" | "clock" | "fetch">;

const TOOL_CLASSES: readonly (new (deps: ToolDeps) => Tool)[] = [
  CwdTool,
  ReadTool,
  InspectFileTool,
  WriteTool,
  ExecTool,
  BatchEditTool,
  EditTool,
  SpawnTool,
  ViewImageTool,
  GenerateImageTool,
];

export function builtinSource(app: ToolDeps): Source {
  return new BuiltinSource(app);
}

class BuiltinSource implements Source {
  readonly id = "builtin-tools";
  private instances: readonly Tool[] | undefined;

  constructor(private readonly app: ToolDeps) {}

  async discover(): Promise<void> {}

  candidates(): Candidates {
    return this.list.map((tool) => {
      const image_models =
        (tool as Tool & { readonly requiresImageModels?: boolean }).requiresImageModels === true;
      return {
        name: tool.name,
        dimension: "tools",
        tool,
        ...(image_models ? { requiresImageModels: true } : {}),
      };
    });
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
    this.instances ??= TOOL_CLASSES.map((Cls) => new Cls(this.app));
    return this.instances;
  }
}
