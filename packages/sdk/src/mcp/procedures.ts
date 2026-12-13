/**
 * MCP 配置面的三条过程：列（每条写在哪一层）、写一条、删一条。
 *
 * 名字照旧版线上那一组（`reference/agents/packages/host/src/modules/api/mcp.ts`，挂在旧版的
 * `config` 路由器下面，所以线上叫 `config.mcp.list` / `.update` / `.delete`）：这一轮的口径是
 * 恢复旧契约，`dev-docs/ledger/TODO.md` 第五节那套「改名 `mcp.*` + 新增 `mcp.setDisabled`」是
 * v4 时代的计划，没有照它办。旧版这三条就是全部 —— 停用不是第四条过程，它是 `update` 里
 * `server.disabled` 那一格（旧版 `modules/api/mcp.ts:63-76` 与 `modules/config/mcp.ts:107-116`），
 * 所以这里也不新增 `setDisabled`。
 *
 * 形状也照旧版：入参 `{ workspaceId, scope, server }` / `{ workspaceId, scope, name }`，出参
 * `{ servers: [{ scope, server }] }`（旧版 `mcp.ts:29-31` 的 `serversResult`）—— 写完也回这一份，
 * 客户端不必再发一次 `list`，也就不必处理「两次请求之间夹进另一处改动」这种两半不一致的处境。
 * 入参那一格叫 `scope` 而不是本仓域里的 `layer`：读的一方按旧版取名字。
 *
 * 判断全在 `McpConfig` 那一侧（哪两层写得进去、与文件里已有条目合并而不是覆盖、这一层没有它就是
 * `not-found`、读不出来的那一份不写）—— 这一层只做三件事：把 `workspaceId` 换成目录、把
 * {@link McpEntry} 摊成线上那一份、把 `McpConfig` 交回的那种「拒」折成跨线的 `HostError`
 * （它自己的立身之本是「拒是一种结果，不是异常」，而线上只认一个值或一次失败）。
 *
 * 这一张表在**模块表**里（`TRD.md` §9 / §10）：由 `plugins/mcp/index.ts` 的 `app.routes.register`
 * 登记，不装那一颗这三条名字就真的不在线上。实现要的那一份服务从根上取（`Mcp.of`）—— 这一份文件
 * 属于那个模块，它知道自己挂在哪个名字上（`App` 不知道）。
 */
import { z } from "zod";

import { borrowedSchema, procedure, type HandlersOf } from "../api/Procedures.js";
import type { App } from "../app/App.js";
import { Mcp } from "../plugins/mcp/Mcp.js";
import { HostError } from "../shared/hostError.js";
import type { McpEntry, McpServer, McpWriteResult } from "./records.js";

/**
 * 五层。取值与 `records.ts` 的 `McpLayer` 是同一份（旧版 `mcp.ts:13-19` 的 `scopeSchema` 同一个
 * 五个词）：那一处是声明，这里是它过 wire 的影子。
 */
const scopeSchema = z.enum([
  "workspace",
  "workspaceAiZen",
  "workspaceAgents",
  "user",
  "userAgents",
]);

/**
 * 出参一律是这一格：这一批服务器 + 每条写在哪一层（旧版 `mcp.ts:29-31`）。
 *
 * `server` 用借来的形状（`borrowedSchema`）：服务器的字段在 `records.ts` 的 `McpServer` 那一处
 * 声明，这里不抄第二份 —— 抄漏一格不会报错，只会让客户端安静地少一个字段。
 *
 * 旧版还有一格 `path`（本仓 `McpEntry` 带着它），线上这一份不带：旧版出网的就是 `scope` +
 * `server` 两格，读的一方按旧版写。
 */
const serversResult = z.object({
  servers: z.array(z.object({ scope: scopeSchema, server: borrowedSchema<McpServer>() })),
});

export const mcpProcedures = {
  /**
   * 列。停用的那几条也在里面（`server.disabled` 为真），并标着它停在哪一层 —— 「重新启用一条」
   * 改的是它所在那一层的文件，不是合并后的清单（那里面根本没有它）。
   */
  "config.mcp.list": procedure({
    kind: "query",
    input: z.object({ workspaceId: z.string() }),
    output: serversResult,
  }),
  /**
   * 写一条：同名（`server.id`）即是改，没有即是加 —— 两者落下去是同一件事（与那一层文件里那一条
   * 合并），旧版因此没有分成两条（`mcp.ts:56-62`）。停用也走这一条：`server.disabled` 为真写进去
   * 就是停用，不带这一格写进去就是启用。
   */
  "config.mcp.update": procedure({
    kind: "mutation",
    input: z.object({
      workspaceId: z.string(),
      scope: scopeSchema,
      server: borrowedSchema<McpServer>(),
    }),
    output: serversResult,
  }),
  /** 删一条。这一层里没有它时由 `McpConfig.remove` 交回 `not-found`，这里折成一次失败 */
  "config.mcp.delete": procedure({
    kind: "mutation",
    input: z.object({ workspaceId: z.string(), scope: scopeSchema, name: z.string() }),
    output: serversResult,
  }),
} as const;

/**
 * 这三条要的那两格：项目行（把 `workspaceId` 换成目录）与模块容器（取本模块的服务）。
 *
 * 挑这两格而不是整个根：`Pick<App, …>` 同时是「根上有没有这一格」的判据。没有 `mcp` 这一格是因为
 * `App` 不为哪个模块开字段（§9 末句）—— 服务按名字取（`Mcp.of`），名字与类型都归模块自己。
 */
export type McpProcedureDeps = Pick<App, "workspaces" | "module">;

export function mcpHandlers(app: McpProcedureDeps): HandlersOf<typeof mcpProcedures> {
  return {
    /**
     * 列：五层读一遍，近层先占住名字（`discover.ts` 的认领），每条带着它在哪一层。
     * 每次问都是现读：这几份文件用户随时会手改（`McpConfig.ts:8-10` 的第 1 条）。
     */
    "config.mcp.list": async ({ workspaceId }) =>
      listed(await Mcp.of(app).config.entries(cwdOf(app, workspaceId))),

    /**
     * 写一条：`McpConfig.save` 只动被点名的那一条，文件里其他键原样留着。
     * 写进不可写的那三层是一种拒（旧版 `modules/config/mcp.ts:160-168` 抛 `unsupported`），
     * 折成 `HostError` 之后客户端拿到的是一次失败，而不是一个看起来写成了的清单。
     */
    "config.mcp.update": async ({ workspaceId, scope, server }) => {
      const { config } = Mcp.of(app);
      const cwd = cwdOf(app, workspaceId);
      accept(await config.save(cwd, scope, server));
      return listed(await config.entries(cwd));
    },

    /**
     * 删一条：这一层里没有它就是 `not-found`（旧版 `mcp.ts:118-132` 同一判断），不另判。
     * 删掉一条会让更远一层的同名定义重新生效 —— 那是这一域的语义（`McpConfig.ts:93-97`），
     * 想停一台服务器要用 `update` 一份 `disabled: true` 的，不是删。
     */
    "config.mcp.delete": async ({ workspaceId, scope, name }) => {
      const { config } = Mcp.of(app);
      const cwd = cwdOf(app, workspaceId);
      accept(await config.remove(cwd, scope, name));
      return listed(await config.entries(cwd));
    },
  };
}

/**
 * 那五层文件以哪个目录为准：项目根（`workspace` / `workspaceAiZen` / `workspaceAgents` 三层
 * 都在它下面，另两层与它无关）。旧版 `mcp.ts:98-107` 的 `cwdOf`。
 *
 * 项目不存在是 `not-found`，不是「五层文件都空着」：层表拼不出路径，给它一份空清单等于说
 * 「这个项目一条 MCP 服务器都没有」，而事实是这个项目不存在（客户端按 id 传错了，或者项目
 * 刚被删掉）。
 */
function cwdOf(app: McpProcedureDeps, workspaceId: string): string {
  const row = app.workspaces.row(workspaceId);
  if (row === undefined) {
    throw new HostError(
      "not-found",
      "workspace-missing",
      `读不出项目「${workspaceId}」的 MCP 配置：库上没有这一行`,
      { entity: "workspace", workspaceId },
    );
  }
  return row.cwd;
}

/** 这一批条目摊成线上那一份：`McpEntry` 的 `layer` 在线上叫 `scope`，`path` 不出网（旧版那两格） */
function listed(entries: readonly McpEntry[]): z.infer<typeof serversResult> {
  return { servers: entries.map((entry) => ({ scope: entry.layer, server: entry.server })) };
}

/**
 * `McpConfig` 交回的那种「拒」折成跨线的失败。
 *
 * 三种来路各说一件事，句子用 `McpConfig` 自己渲染好的那一句（它知道那个路径，这一层只知道一个
 * 原因词）：
 *
 * - `not-writable`：这一层不归宿主写 —— 旧版分类是 `unsupported`（ACP 的 -32601）；
 * - `not-found`：这一层里没有这个名字 —— 旧版是 `not_found`（-32002）；
 * - `unreadable`：那一层文件读不出来，宿主不覆盖它 —— 旧版是 `config_invalid`。本仓的分类表里
 *   没有这一档（`shared/hostError.ts:11-12` 只有七类），落在 `invalid-params` 上：这一次调用此刻
 *   办不成，用户改一下那份文件再试就成。
 */
function accept(result: McpWriteResult): void {
  if (result.ok) return;
  switch (result.reason) {
    case "not-writable":
      throw new HostError("unsupported", "mcp-layer-not-writable", result.message, {
        path: result.path,
        reason: result.reason,
      });
    case "not-found":
      throw new HostError("not-found", "mcp-server-missing", result.message, {
        path: result.path,
        reason: result.reason,
      });
    case "unreadable":
      throw new HostError("invalid-params", "mcp-config-unreadable", result.message, {
        path: result.path,
        reason: result.reason,
      });
  }
}
