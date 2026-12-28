import { isAbsolute, join } from "node:path";

import type { ToolHookContext } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { scanVerdictOf } from "./verdict.js";

export { ALLOW_NODE_MODULES, scanVerdictOf } from "./verdict.js";
export type { ScanVerdict } from "./verdict.js";

export class ScanGuardPlugin implements Plugin {
  readonly id = "scan-guard";

  install(app: App): void {
    app.pipeline("toolStart", async (ctx, next) => {
      const denied = verdictOfCall(ctx);

      if (denied === undefined) return await next();
      return denied;
    });
  }
}

function verdictOfCall(ctx: ToolHookContext): string | undefined {
  const call = ctx.tool_call;
  const name = call.tool?.name ?? "";
  return scanVerdictOf(name, call.parsed_args, baseDirOf(call.cwd, call.parsed_args));
}

function baseDirOf(cwd: string, args: unknown): string {
  if (typeof args !== "object" || args === null) return cwd;
  const given = (args as { cwd?: unknown }).cwd;
  if (typeof given !== "string" || given === "") return cwd;
  return isAbsolute(given) ? given : join(cwd, given);
}
