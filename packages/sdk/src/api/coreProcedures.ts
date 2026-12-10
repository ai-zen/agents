/**
 * 核心过程表：必装的那一组，静态可核。模块的过程按模块注册，运行期再并进路由器。
 *
 * 这一张表是 2026-12-10 冻结的那一批：下面这些名字与它们的入参、出参形状不再改，新域只许往表上
 * 加名字。冻结之前 `cli` 仓一行没动，冻结之后它当轮接。
 * 这里会出什么错：同一个名字的入参被改窄，客户端不会报错，它只是有一格从此永远传不进来。
 */
import { z } from "zod";

import type { App } from "../app/App.js";
import { dimensionSchema } from "../definition/Permissions.js";
import { noticeHandlers, noticeProcedures } from "../notice/procedures.js";
import { sessionHandlers, sessionProcedures } from "../session/procedures.js";
import { workspaceHandlers, workspaceProcedures } from "../workspace/procedures.js";
import { procedure, type HandlersOf } from "./Procedures.js";

/**
 * 一个候选为什么没被装上，过线那一份。四种来路各自能回答一句不同的话。
 * 形状与 `workspace/Assembly.ts` 的 `Rejection` 是同一件事：那边是算出来的值，这里是它的校验。
 */
const rejectionSchema = z.union([
  z.object({ name: z.string(), why: z.literal("missing-domain"), domain: z.string() }),
  z.object({ name: z.string(), why: z.literal("model-input"), needs: z.enum(["image", "file"]) }),
  z.object({
    name: z.string(),
    why: z.enum(["not-allowed", "denied"]),
    dimension: dimensionSchema,
  }),
  z.object({
    name: z.string(),
    why: z.literal("excluded"),
    by: z.enum(["one-shot", "subagent", "child-session"]),
  }),
]);

/**
 * 握手那一组：客户端靠它知道这台宿主会哪些过程，免得发一条没人接的名字再等超时。
 * `protocolVersion` 是我们自己这一层的版本；ACP 那边有它自己的协商，两件事各报各的。
 * `versions` 三格是这一份构建自报的版本（宿主 / SDK / Core）：三个数都在构建期定死，
 * 因为 SDK 与 Core 被捆进宿主产物，运行期读不到它们的 `package.json`。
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
      /** 这一份构建是哪一版：三格都必填，没给 `versions` 的宿主报三格 `unknown` */
      versions: z.object({ host: z.string(), sdk: z.string(), core: z.string() }),
    }),
  }),
  "host.diagnostics": procedure({
    kind: "query",
    input: z.object({ sessionId: z.string().min(1) }),
    output: z.object({ report: z.array(rejectionSchema) }),
  }),
} as const;

export const coreProcedures = {
  ...workspaceProcedures,
  ...sessionProcedures,
  ...noticeProcedures,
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
      versions: app.versions,
    }),

    /**
     * 那一段会话的能力报告：目录里明明有这个技能、模型却看不见时问这一条。
     * 按需问，不塞进打开会话时那份快照 —— 它不是每开一段就要的东西，而快照是。
     */
    "host.diagnostics": async ({ sessionId }) => ({
      // 过程表那份出参是一个普通数组：装配结果交回的是只读的一份，这里拷一次
      report: [...(await app.sessions.diagnostics(sessionId))],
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
    ...noticeHandlers(app),
    ...hostHandlers(app),
  } satisfies HandlersOf<CoreProcedures>;
}
