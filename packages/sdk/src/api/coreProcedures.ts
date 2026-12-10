/**
 * 核心过程表：必装的那一组，静态可核。模块的过程按模块注册，运行期再并进路由器。
 *
 * 这一张表是 2026-12-10 冻结的那一批：下面这些名字与它们的入参、出参形状不再改，新域只许往表上
 * 加名字。冻结之前 `cli` 仓一行没动，冻结之后它当轮接。
 * 这里会出什么错：同一个名字的入参被改窄，客户端不会报错，它只是有一格从此永远传不进来。
 */
import { z } from "zod";

import type { App } from "../app/App.js";
import { sessionHandlers, sessionProcedures } from "../session/procedures.js";
import { workspaceHandlers, workspaceProcedures } from "../workspace/procedures.js";
import { procedure, type HandlersOf } from "./Procedures.js";

/**
 * 握手那一组：客户端靠它知道这台宿主会哪些过程，免得发一条没人接的名字再等超时。
 * `protocolVersion` 是我们自己这一层的版本；ACP 那边有它自己的协商，两件事各报各的。
 */
export const hostProcedures = {
  "host.initialize": procedure({
    kind: "query",
    input: z.void(),
    output: z.object({
      protocolVersion: z.literal(1),
      /** 过程表上的全部名字，含订阅 */
      procedures: z.array(z.string()),
      /** 根上装着的模块名；不装模块时是空数组 */
      modules: z.array(z.string()),
    }),
  }),
} as const;

export const coreProcedures = {
  ...workspaceProcedures,
  ...sessionProcedures,
  ...hostProcedures,
} as const;

export type CoreProcedures = typeof coreProcedures;

/**
 * 过程名由表派生：核心表的键，加上根上登记的每一张表。
 * 这里会出什么错：另写一份清单，加一条过程就要改两处，漏改的那一处不报错 —— 客户端因此以为
 * 某个名字不存在，而宿主这边它明明在线。
 */
function procedureNames(app: App): string[] {
  return [
    ...Object.keys(coreProcedures),
    ...app.routes.list().flatMap((table) => Object.keys(table)),
  ];
}

function hostHandlers(app: App): HandlersOf<typeof hostProcedures> {
  return {
    "host.initialize": () => ({
      protocolVersion: 1,
      procedures: procedureNames(app),
      modules: app.modules.names(),
    }),
  };
}

/**
 * 核心表的实现：键由 CoreProcedures 定，表上少一个名字这里就编不过。
 * 这里会出什么错：表上添一条而这里没跟上，返回值缺那个键，编译器直接报。
 */
export function coreHandlers(app: App): HandlersOf<CoreProcedures> {
  return {
    ...workspaceHandlers(app),
    ...sessionHandlers(app),
    ...hostHandlers(app),
  } satisfies HandlersOf<CoreProcedures>;
}
