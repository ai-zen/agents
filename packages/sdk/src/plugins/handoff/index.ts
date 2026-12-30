import type { Agent } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { autoHandoffHooks } from "./Auto.js";
import { handoffDefinitionCells, handoffRowCells } from "./cells.js";
import { type HandoffGate, sessionIdOf } from "./Gate.js";
import { handoffRoutes } from "../trpc/routes/handoff.js";
import { textOf } from "../../app/document.js";
import { Handoff } from "./Handoff.js";

export { Handoff } from "./Handoff.js";
export type { HandoffDeps } from "./Handoff.js";
export { DEFAULT_HANDOFF_LINE, HANDOFF_EXT_KEY, handoffDefinitionCells } from "./cells.js";
export { handoffRoutes } from "../trpc/routes/handoff.js";

export class HandoffPlugin implements Plugin {
  readonly id = "handoff";

  install(app: App): void {
    const service = new Handoff(app);

    app.rows.claim("session", handoffRowCells);
    app.rows.claim("agent", handoffDefinitionCells);

    app.handoff = service;

    const auto = autoHandoffHooks(app);
    app.pipeline("idle", async (ctx, next) => {
      await auto.onIdle(ctx);
      return await next();
    });

    app.pipeline("toolStart", async (ctx, next) => {
      const denied = gateOf(service, ctx)?.onToolStart(ctx);
      if (denied === undefined) return await next();
      return denied;
    });

    app.pipeline("toolEnd", async (ctx, next) => {
      gateOf(service, ctx)?.onToolEnd(ctx);
      return await next();
    });
    app.pipeline("outerLoopStart", async (ctx, next) => {
      gateOf(service, ctx)?.onOuterLoopStart(ctx);
      return await next();
    });
    app.pipeline("outerLoopEnd", async (ctx, next) => {
      gateOf(service, ctx)?.onOuterLoopEnd();
      return await next();
    });
    app.pipeline("abort", async (ctx, next) => {
      gateOf(service, ctx)?.onAbort();
      return await next();
    });
    app.pipeline("stop", async (ctx, next) => {
      gateOf(service, ctx)?.onStop();
      return await next();
    });
    app.pipeline("kill", async (ctx, next) => {
      gateOf(service, ctx)?.onKill();
      return await next();
    });

    app.on("session.agentRemoved", (event) => {
      const session_id = textOf(event.session_id);
      if (session_id === undefined) return;
      service.forgetAgent(session_id);
    });
    app.on("session.removed", (event) => {
      const session_id = textOf(event.session_id);
      if (session_id === undefined) return;
      service.forget(session_id);
    });

    app.routes.push(handoffRoutes);
  }
}

function gateOf(service: Handoff, ctx: { readonly agent?: Agent }): HandoffGate | undefined {
  const session_id = sessionIdOf(ctx.agent);
  return session_id === undefined ? undefined : service.gateAt(session_id);
}
