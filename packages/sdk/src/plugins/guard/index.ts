import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { guardRoutes } from "../trpc/routes/guard.js";
import { Guard } from "./Guard.js";
import { guardDefinitionCells } from "./cells.js";

export { GUARD_BLOCKED_NOTICE_CODE, Guard } from "./Guard.js";
export type { GuardDeps, ThresholdWrites } from "./Guard.js";
export { DEFAULT_GUARD_LINE, GUARD_EXT_KEY, guardDefinitionCells } from "./cells.js";
export { guardRoutes } from "../trpc/routes/guard.js";

export class GuardPlugin implements Plugin {
  readonly id = "guard";
  readonly requires = ["handoff"];
  readonly needs = ["definitions", "sessions"] as const;

  install(app: App): void {
    const service = new Guard(app);

    app.rows.claim("definition", guardDefinitionCells);

    app.guard = service;
    app.pipeline("innerLoopStart", async (ctx, next) => {
      const denied = service.judge(ctx.agent);

      if (denied === undefined) return await next();
      return denied;
    });

    app.routes.push(guardRoutes);
  }
}
