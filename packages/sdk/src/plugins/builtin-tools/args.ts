import type { AgentNS, Tool, ToolCallContext } from "@ai-zen/agents-core";

export abstract class ArgsTool implements Tool {
  abstract readonly name: string;

  abstract readonly description: string;

  abstract readonly parameters: AgentNS.ToolParameters;

  async call(input: unknown, ctx: ToolCallContext): Promise<AgentNS.ToolResult> {
    const args = objectArg(input);
    if (typeof args === "string") return args;
    return await this.run(args, ctx);
  }

  protected abstract run(
    args: Record<string, unknown>,
    ctx: ToolCallContext,
  ): Promise<AgentNS.ToolResult>;
}

export function objectArg(input: unknown): Record<string, unknown> | string {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return `The arguments must be a JSON object, got ${kindOf(input)}`;
  }
  return input as Record<string, unknown>;
}

export function stringArg(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key];
  return typeof value === "string" ? value : undefined;
}

export function positiveArg(args: Record<string, unknown>, key: string): number | undefined {
  const value = args[key];
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

export function numberArg(args: Record<string, unknown>, key: string): number | undefined {
  const value = args[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function json(value: unknown): string {
  return JSON.stringify(value);
}

export function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

export function nullableString(value: unknown): string | null | undefined {
  if (value === null) return null;
  return nonEmptyString(value);
}

export function requireCaller(
  ctx: ToolCallContext,
  tool: string,
  missing: (tool: string) => Error,
): string {
  const caller = ctx.session_id;
  if (caller === undefined || caller === "") throw missing(tool);
  return caller;
}

function kindOf(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "an array";
  return `a ${typeof value}`;
}
