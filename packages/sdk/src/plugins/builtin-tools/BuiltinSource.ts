import type { Tool } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import { staticToolSource, type Source, type ToolRequirements } from "../workspace/Sources.js";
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

const TOOL_REQUIREMENTS: Readonly<Record<string, ToolRequirements>> = {
  generate_image: { requires: "assets", requiresImageModels: true },
  view_image: { requires: "assets", requiresModelInput: "image" },
};

export function builtinSource(app: ToolDeps): Source {
  return staticToolSource(
    {
      id: "builtin-tools",
      create: (deps: ToolDeps) => TOOL_CLASSES.map((Cls) => new Cls(deps)),
      extra: (tool) => TOOL_REQUIREMENTS[tool.name] ?? {},
    },
    app,
  );
}
