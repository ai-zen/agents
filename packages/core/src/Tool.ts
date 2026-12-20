import { AgentNS } from "./AgentNS.js";
import type { ToolCallContext } from "./ToolCallContext.js";

export interface Tool {

  readonly name: string;

  readonly description: string;

  readonly parameters: AgentNS.ToolParameters;

  readonly requires?: string;
  readonly requiresModelInput?: "image" | "file";

  call(input: unknown, ctx: ToolCallContext): Promise<AgentNS.ToolResult>;
}

export type ToolDeclaration = Pick<Tool, "name" | "description" | "parameters">;
