/**
 * 核心过程表：必装的那一组，静态可核。模块的过程按模块注册，运行期再并进路由器。
 *
 * 这一张表是 2026-12-10 冻结的那一批：下面这些名字与它们的入参、出参形状不再改，新域只许往表上
 * 加名字。冻结之前 `cli` 仓一行没动，冻结之后它当轮接。
 * 冻结之后加上的第一组是 `asset.*`（素材上传入口，`asset/AssetProcedures` 那张表并进来）：
 * 表上多了一个名字，已有那几条的形状一格没动。
 * 再往后是这一次的一组：`notice.delete`、`asset.list`、`workspace.rename` 与 `config.mcp.*` 三条
 * （`mcp/procedures.ts`：那三条的域在 `mcp/`，旧版线上名字挂在 `config.` 下面，两个名字说的是
 * 同一件事）。这一批同样只是表上多了几个名字，已有那几条的入参与出参一格没动。
 * 再往后是配置面的写口：`config.get` / `config.update` / `config.defaults.update` 与端点的三条
 * （`config/procedures.ts`）。这一组同样是「表上多了几个名字」—— 旧版线上就挂着这六个，形状照它。
 * 再往后是交接域的三条：`handoff.start` / `handoff.cancel` / `handoff.status`（`handoff/procedures.ts`）。
 * 前两条旧版线上就有（`reference/agents/.../modules/api/handoff.ts:47-83`），第三条是本仓加的读态。这一组
 * 同样只是表上多了几个名字，已有那几条的入参与出参一格没动。
 * 再往后是定义面的六条：`config.agents.list` / `.get` / `.create` / `.update` / `.delete` /
 * `.reset`（`definition/procedures.ts`）。域在 `definition/`，名字在 `config.` 下面 —— 旧版就是那么
 * 挂的（`reference/agents/.../modules/api/config.ts:210`），与 `config.mcp.*` 同一条。这一组同样只是
 * 表上多了六个名字，已有那几条的入参与出参一格没动。
 * 再往后是搜索域的两条：`search.messages` / `search.sessions`（`search/procedures.ts`）。名字与形状
 * 照旧版（`reference/agents/packages/host/src/modules/api/search.ts:47`、`:56`），两条都是 query，出参
 * 都是数组。这一组同样只是表上多了两个名字，已有那几条一格没动。
 * 再往后是宿主自己的那两条：`host.upgrade` / `host.shutdown`（旧版同一组，`reference/agents/packages/
 * host/src/modules/api/host.ts:35`、`:50`）。名字与形状照旧版；实现在宿主那一层（停这台进程不是 SDK
 * 的事），表上这两格只是名字，SDK 给出的默认答复是 `unsupported` / `lifecycle-missing`。这一次同样
 * 只是表上多了两个名字，已有那几条的入参与出参一格没动。
 * 再往后是一次性会话那一条：`runtime.agent.runOnce`（`session/oneShot.ts`；旧版同一处，
 * `reference/agents/packages/host/src/modules/api/agentRunOnce.ts:55-66`）。名字与入参、出参照旧版：
 * 一个 `cwd`、一条 `agentId`、一句话，回 `{ messages }`。它不在 `session.` 下面，因为这条路上不建
 * 任何会话行 —— 跑完就散。这一次同样只是表上多了一个名字，已有那几条的入参与出参一格没动。
 * 再往后是表单域的两条：`form.list` / `form.answer`（`form/procedures.ts`；旧版
 * `reference/agents/packages/host/src/modules/api/form.ts:43-59`）。名字与入参、出参照旧版，这一个域
 * 本身是这一轮才立起来的（`form/`）。这一次同样只是表上多了两个名字，已有那几条的入参与出参一格没动。
 *
 * 这里会出什么错：同一个名字的入参被改窄，客户端不会报错，它只是有一格从此永远传不进来。
 */
import { z } from "zod";

import type { App } from "../app/App.js";
import { assetHandlers, assetProcedures } from "../asset/procedures.js";
import { configHandlers, configProcedures } from "../config/procedures.js";
import { definitionHandlers, definitionProcedures } from "../definition/procedures.js";
import { dimensionSchema } from "../definition/Permissions.js";
import { formHandlers, formProcedures } from "../form/procedures.js";
import { handoffHandlers, handoffProcedures } from "../handoff/procedures.js";
import { mcpHandlers, mcpProcedures } from "../mcp/procedures.js";
import { noticeHandlers, noticeProcedures } from "../notice/procedures.js";
import { searchHandlers, searchProcedures } from "../search/procedures.js";
import { oneShotHandlers, oneShotProcedures } from "../session/oneShot.js";
import { sessionHandlers, sessionProcedures } from "../session/procedures.js";
import { HostError } from "../shared/hostError.js";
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
      /**
       * 旧版握手那一格的名字与形状（`reference/agents/packages/host/src/modules/api/host.ts:23-33`
       * 的 `host.version`：`{ version: z.string(), deps: { core, sdk } }`）。客户端那一侧读的是
       * `const { version } = await api.host.version.query()`（`packages/client/src/host.test.ts:194`），
       * 而 `connectHostApi` 的握手也拿它探活。`versions.host` 与 `version` 是同一个值，
       * `deps.core` / `deps.sdk` 与 `versions.core` / `versions.sdk` 是同样的两个值 —— 旧版那三格
       * 不删，名字照旧，因为读的一方按旧版写。
       */
      version: z.string(),
      deps: z.object({ core: z.string(), sdk: z.string() }),
    }),
  }),
  "host.diagnostics": procedure({
    kind: "query",
    input: z.object({ sessionId: z.string().min(1) }),
    output: z.object({ report: z.array(rejectionSchema) }),
  }),
  /**
   * 升级（旧版 `reference/agents/packages/host/src/modules/api/host.ts:35-38`）。
   *
   * 入参只有一个版本号，schema 只判「非空」：范围、tag、`latest` 是不是一个具体的号由宿主那一侧判
   * （`packages/sdk/src/host/lifecycle.ts` 的 `HostLifecycle.upgrade`），那一句带着 `invalid-params`
   * 与 `details`。出参那一格 `restarting: true` 是字面量：交回它就等于说「这台进程随后就退」，
   * 调用方别指望这条连接还活着。
   */
  "host.upgrade": procedure({
    kind: "mutation",
    input: z.object({ version: z.string().min(1) }),
    output: z.object({ version: z.string(), restarting: z.literal(true) }),
  }),
  /**
   * 关掉宿主（旧版 `reference/agents/packages/host/src/modules/api/host.ts:50-54`）。
   *
   * 入参是空的：「关掉」没有可选项 —— 关哪个宿主由这条连接决定（它就是连着的那一个），确认在客户端
   * 做，宿主不为此再接一个 `confirm` 参数。回 `{ accepted: true }` 而不是「关完了」：收尾排在答复
   * 之后（连接会被断掉，那正是关掉宿主的一部分），客户端拿到这一句就知道已经受理。
   */
  "host.shutdown": procedure({
    kind: "mutation",
    input: z.void(),
    output: z.object({ accepted: z.literal(true) }),
  }),
} as const;

export const coreProcedures = {
  ...configProcedures,
  ...definitionProcedures,
  ...workspaceProcedures,
  ...sessionProcedures,
  ...oneShotProcedures,
  ...handoffProcedures,
  ...noticeProcedures,
  ...assetProcedures,
  ...mcpProcedures,
  ...searchProcedures,
  ...formProcedures,
  ...hostProcedures,
} as const;

export type CoreProcedures = typeof coreProcedures;

/**
 * 过程名的联合类型。客户端按名字分派（`api[name]`）、按名字开一张表时用它，不许手抄字符串：
 * 表上多一条名字，这一格自动跟着长，而手抄的那一份不会。
 */
export type CoreProcedureName = keyof CoreProcedures;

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
      // 旧版 `host.version` 那三格：同一个构建自报的版本，只是换了旧版的名字与层级
      version: app.versions.host,
      deps: { core: app.versions.core, sdk: app.versions.sdk },
    }),

    /**
     * 那一段会话的能力报告：目录里明明有这个技能、模型却看不见时问这一条。
     * 按需问，不塞进打开会话时那份快照 —— 它不是每开一段就要的东西，而快照是。
     */
    "host.diagnostics": async ({ sessionId }) => ({
      // 过程表那份出参是一个普通数组：装配结果交回的是只读的一份，这里拷一次
      report: [...(await app.sessions.diagnostics(sessionId))],
    }),

    /**
     * 这两格的实现在宿主那一层（`packages/sdk/src/host/lifecycle.ts`）：停这台进程、以升级为理由退出、
     * 写升级 pin —— 三件事 SDK 一件也做不了，它连「自己是不是一个进程」都不知道。
     *
     * 这里给的是「装了生命周期端口的宿主」之外的默认答复：一条结构化的 `unsupported`，不是抛。
     * 真宿主在处理器表里用同名两格把这两条盖掉（`packages/sdk/src/host/cli.ts` 的那一张表）；
     * 没盖的宿主（用例、脚本、别人的装配）收到这条调用时，该看到的正是「这台宿主不会停/不会升」，
     * 而不是一个 `internal`。
     */
    "host.upgrade": () => {
      throw lifecycleMissing("host.upgrade");
    },
    "host.shutdown": () => {
      throw lifecycleMissing("host.shutdown");
    },
  };
}

/**
 * 「这台宿主没有生命周期端口」那一句：同一个意思，两句不同的原文，各自点名是哪一条过程。
 * 分类是 `unsupported`（这条路这一台宿主没有），业务码 `lifecycle-missing` —— 客户端据此把
 * 「关闭宿主」「升级」两个入口关掉，与「宿主自己炸了」分开。
 */
function lifecycleMissing(name: string): HostError {
  return new HostError(
    "unsupported",
    "lifecycle-missing",
    `这台宿主跑不了「${name}」：它起动时没有接生命周期端口，这里没有谁能停掉或者升级这个进程`,
    { procedure: name },
  );
}

/**
 * 核心表的实现：键由 CoreProcedures 定，表上少一个名字这里就编不过。
 * 这里会出什么错：表上添一条而这里没跟上，返回值缺那个键，编译器直接报。
 */
export function coreHandlers(app: App): HandlersOf<CoreProcedures> {
  return {
    ...configHandlers(app),
    ...definitionHandlers(app),
    ...workspaceHandlers(app),
    ...sessionHandlers(app),
    ...oneShotHandlers(app),
    ...handoffHandlers(app),
    ...noticeHandlers(app),
    ...assetHandlers(app),
    ...mcpHandlers(app),
    ...searchHandlers(app),
    ...formHandlers(app),
    ...hostHandlers(app),
  } satisfies HandlersOf<CoreProcedures>;
}
