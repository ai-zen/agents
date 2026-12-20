import type { AnyProcedure, AnyRouter } from "@trpc/server";

import type { App } from "../../app/App.js";
import { builtinRoutes } from "./routes/index.js";
import { hostTrpc, type HostRoutes } from "./t.js";

export type HostApiRouter = AnyRouter;

export function createHostApiRouter(routes: readonly HostRoutes[] = builtinRoutes): HostApiRouter {
  return hostTrpc.router(Object.assign({}, ...routes) as Record<string, AnyProcedure>);
}

export function routeNames(routes: readonly HostRoutes[]): string[] {
  return routes.flatMap((route) => Object.keys(route));
}

export function hostRoutesOf(app: Pick<App, "routes">): HostRoutes[] {
  return [...builtinRoutes, ...app.routes];
}
