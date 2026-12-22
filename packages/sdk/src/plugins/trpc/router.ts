import type { AnyProcedure, AnyRouter } from "@trpc/server";

import type { App } from "../../app/App.js";
import { builtinRoutes, trpcRoutes } from "./routes/index.js";
import { hostTrpc, type HostRoutes } from "./t.js";

export type HostApiRouter = AnyRouter;

type UnionToIntersection<U> = (U extends unknown ? (k: U) => void : never) extends (
  k: infer I,
) => void
  ? I
  : never;

// 路由表写的是点串（`session.history`），交给 tRPC 的得是分段对象：tRPC 的 router 按名字逐段往下走，
// 客户端的 `client.session.history` 就是这么来的。线路上还是同一条 `session.history`。
type Split<Key extends string, Value> = Key extends `${infer Head}.${infer Rest}`
  ? { [P in Head]: Split<Rest, Value> }
  : { [P in Key]: Value };

type SimplifyDeep<T> = T extends AnyProcedure ? T : { [K in keyof T]: SimplifyDeep<T[K]> };

export type NestedRoutes<Flat extends HostRoutes> = SimplifyDeep<
  UnionToIntersection<{ [K in keyof Flat & string]: Split<K, Flat[K]> }[keyof Flat & string]>
>;

type MergedFlat<Routes extends readonly HostRoutes[]> = UnionToIntersection<Routes[number]>;

export const hostApiRouter = hostTrpc.router(
  nest(mergedFlat(builtinRoutes)) as unknown as NestedRoutes<MergedFlat<typeof builtinRoutes>>,
);

export type HostRouter = typeof hostApiRouter;

export function createHostApiRouter(routes: readonly HostRoutes[] = builtinRoutes): HostApiRouter {
  return hostTrpc.router(nest(mergedFlat(routes)) as unknown as HostRoutes);
}

export function routeNames(routes: readonly HostRoutes[]): string[] {
  return routes.flatMap((route) => Object.keys(route));
}

export function hostRoutesOf(app: Pick<App, "routes">): HostRoutes[] {
  return [...trpcRoutes, ...app.routes];
}

function mergedFlat(tables: readonly HostRoutes[]): HostRoutes {
  return Object.assign({}, ...tables) as HostRoutes;
}

function nest(flat: HostRoutes): Record<string, unknown> {
  const root: Record<string, unknown> = {};
  for (const [path, procedure] of Object.entries(flat)) {
    const segments = path.split(".");
    const leaf = segments[segments.length - 1] ?? path;
    let branch = root;
    for (const segment of segments.slice(0, -1)) branch = branchOf(branch, segment);
    branch[leaf] = procedure;
  }
  return root;
}

function branchOf(parent: Record<string, unknown>, segment: string): Record<string, unknown> {
  const found = parent[segment];
  if (typeof found === "object" && found !== null) return found as Record<string, unknown>;
  const created: Record<string, unknown> = {};
  parent[segment] = created;
  return created;
}
