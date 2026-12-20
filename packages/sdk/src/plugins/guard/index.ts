import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { Guard } from "./Guard.js";
import { guardDefinitionCells } from "./cells.js";
import { guardHandlers, guardProcedures } from "./procedures.js";

export { GUARD_BLOCKED_NOTICE_CODE, Guard } from "./Guard.js";
export type { GuardDeps, ThresholdWrites } from "./Guard.js";
export { DEFAULT_GUARD_LINE, GUARD_EXT_KEY, guardDefinitionCells } from "./cells.js";
export { guardHandlers, guardProcedures } from "./procedures.js";

export const guard: Plugin = {
  id: "guard",
  requires: ["handoff"],
  install(app: App): void {
    const service = new Guard(app);

    app.rows.claim("definition", guardDefinitionCells);

    app.provide("guard", () => service);
    app.pipeline("innerLoopStart").use(async (ctx, next) => {
      const denied = service.judge(ctx.agent);

      if (denied === undefined) return await next();
      return denied;
    });

    app.routes.register(guardProcedures, guardHandlers(service));
  },
};
