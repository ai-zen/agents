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

export const handoff: Plugin = {
  id: "handoff",
  install(app: App): void {
    const service = new Handoff(app);

    app.rows.claim("session", handoffRowCells);
    app.rows.claim("definition", handoffDefinitionCells);

    app.provide("handoff", () => service);

    const auto = autoHandoffHooks(app);
    app.pipeline("idle").use(async (ctx, next) => {
      auto.onIdle(ctx);
      return await next();
    });

    app.pipeline("toolStart").use(async (ctx, next) => {
      const denied = gateOf(service, ctx)?.onToolStart(ctx);
      if (denied === undefined) return await next();
      return denied;
    });

    app.pipeline("toolEnd").use(async (ctx, next) => {
      gateOf(service, ctx)?.onToolEnd(ctx);
      return await next();
    });
    app.pipeline("outerLoopStart").use(async (ctx, next) => {
      gateOf(service, ctx)?.onOuterLoopStart(ctx);
      return await next();
    });
    app.pipeline("outerLoopEnd").use(async (ctx, next) => {
      gateOf(service, ctx)?.onOuterLoopEnd();
      return await next();
    });
    app.pipeline("abort").use(async (ctx, next) => {
      gateOf(service, ctx)?.onAbort();
      return await next();
    });
    app.pipeline("stop").use(async (ctx, next) => {
      gateOf(service, ctx)?.onStop();
      return await next();
    });
    app.pipeline("kill").use(async (ctx, next) => {
      gateOf(service, ctx)?.onKill();
      return await next();
    });

    app.on("agent.removed", (event) => {
      const sessionId = textOf(event.sessionId);
      if (sessionId === undefined) return;
      service.forgetAgent(sessionId);
    });
    app.on("session.removed", (event) => {
      const sessionId = textOf(event.sessionId);
      if (sessionId === undefined) return;
      service.forget(sessionId);
    });

    app.routes.push(handoffRoutes);
  },
};

function gateOf(service: Handoff, ctx: { readonly agent?: Agent }): HandoffGate | undefined {
  const sessionId = sessionIdOf(ctx.agent);
  return sessionId === undefined ? undefined : service.gateAt(sessionId);
}
