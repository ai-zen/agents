/** 项目域的过程与实现：入参与出参的形状只写在过程表上，别的层不另写一份校验。 */
import { statSync } from "node:fs";
import { resolve } from "node:path";

import { z } from "zod";

import type { App } from "../app/App.js";
import { procedure, type HandlersOf } from "../api/Procedures.js";
import { HostError } from "../shared/hostError.js";
import { listMentionFiles } from "./mentions.js";
import { workspaceRowSchema } from "./records.js";
import { reloadWorkspace } from "./reload.js";

/**
 * 刷新一个项目的回执（账 5.20 的口径）：「这一次刷新实际看见什么」。
 *
 * 旧版那一份是三格（`reference/agents/packages/host/src/modules/api/scope.ts:14-18` 的
 * `{ total, refreshed, failed: [{ cwd, reason }] }`），报的是一**批**容器的账；这里只有一个项目，
 * 于是三格换成这个项目看见了什么：
 *
 * - `reread`：「重读盘上那三份」各自成了没有，没成的各带一句原因（旧版 `failed[]` 的那一格）；
 * - `sources` / `available` / `before`：逐来源的候选数，以及技能 / 用户工具 / MCP 服务器三档读数；
 *   `before` 是刷新之前那一刻的同样三个数 —— 两个数一比就是「这三档变没变」；
 * - `disconnected`：照 MCP 来源既有对账被断掉的连接（只断不连，名单即那几个服务器名）；
 * - `contents`：配置与定义那两份的内容变没变（改一声名字、改一格配置都在这里分得开）；
 * - `changed` / `changes`：「变了什么」，一句一条。只回一个 `{}` 的话，调用方没法回答这个问题 —
 *   而「刷新完到底变了什么」正是这一条过程存在的理由。
 */
const workspaceReloadOutput = z.object({
  workspaceId: z.string(),
  /** 项目行上那个目录（绝对路径，`Workspaces.ensure` 归一过的那一份） */
  cwd: z.string(),
  /** 刷新之前这个项目有没有活物；`false` 时没有东西需要重装，下面的读数仍是盘上现状 */
  live: z.boolean(),
  /** 三份盘上的文件各读成了没有；`false` 的那一份这个项目仍在用旧的（原因在 `errors` 里） */
  reread: z.object({ config: z.boolean(), definitions: z.boolean(), mcp: z.boolean() }),
  errors: z.array(
    z.object({ stage: z.enum(["config", "definitions", "mcp"]), reason: z.string() }),
  ),
  /** 逐来源：这一趟它报上来几条候选，按维一个数 */
  sources: z.array(
    z.object({
      id: z.string(),
      tools: z.number(),
      skills: z.number(),
      subagents: z.number(),
      mcps: z.number(),
      /** 这一趟它的发现抛错、被跳过：它报的是上一趟留下的那几条 */
      failed: z.boolean(),
    }),
  ),
  /** 账 5.20 要看的三档：技能几条、用户工具几条、MCP 服务器几条 */
  available: z.object({ skills: z.number(), userTools: z.number(), mcps: z.number() }),
  /** 刷新之前那一刻的同样三个数（同一口径，所以可比） */
  before: z.object({ skills: z.number(), userTools: z.number(), mcps: z.number() }),
  /** 被断掉的连接：这一趟之前它在连接表里、发现之后成了 `disconnected` 的那几个服务器名 */
  disconnected: z.array(z.string()),
  contents: z.object({
    config: z.boolean(),
    definitions: z.object({ count: z.number(), changed: z.boolean() }),
  }),
  /** 这一趟前后有没有变化（四个数、两份内容、断掉的连接，任一变了就是 `true`） */
  changed: z.boolean(),
  /** 变了什么，一句一条；没变就是空数组 */
  changes: z.array(z.string()),
});

/** 入参里没有 id：id 由宿主编，线上带一个进来就能覆盖别人的行 */
export const workspaceProcedures = {
  "workspace.list": procedure({
    kind: "query",
    input: z.void(),
    output: z.array(workspaceRowSchema),
  }),
  /**
   * 认目录。`name` 是裸 `z.string()`（旧版 `workspace.ts:37-39` 也是裸的，没有 `.min(1)`）：
   * 没给名字与给了个空串是同一件事 —— 都按「没给名字」处置，取目录自己的名字（见
   * `Workspaces.ensure`）。空串不在边界上丢：客户端传了什么，这一层就交下去什么。
   */
  "workspace.ensure": procedure({
    kind: "mutation",
    input: z.object({ cwd: z.string().min(1), name: z.string().optional() }),
    output: z.object({ workspace: workspaceRowSchema }),
  }),
  /**
   * 删项目。`sessions` 是**被连带删掉的会话 id 清单**（旧版 `workspace.ts:84-86` 那一格就是
   * `z.array(z.string())`）：客户端在删之前用 `session.list` 数出来的也是同一批。
   * 本仓另加了 `messages` / `inbox` 两个计数 —— 多给的字段对旧客户端无害，删一次付出多少代价
   * 不用再去数一遍。
   */
  "workspace.remove": procedure({
    kind: "mutation",
    input: z.object({ workspaceId: z.string().min(1) }),
    output: z.object({
      sessions: z.array(z.string()),
      messages: z.number(),
      inbox: z.number(),
    }),
  }),
  /**
   * 改名。入参与出参照旧版逐字同形（`reference/agents/packages/host/src/modules/api/workspace.ts:72-78`）：
   * `{ workspaceId: z.string().min(1), name: z.string().min(1) }` → `{ workspace }`。两格都有
   * `min(1)`，因为旧版就是有的（与本表别处那些裸 `z.string()` 的 id 不同：那几条旧版也是裸的）。
   */
  "workspace.rename": procedure({
    kind: "mutation",
    input: z.object({ workspaceId: z.string().min(1), name: z.string().min(1) }),
    output: z.object({ workspace: workspaceRowSchema }),
  }),
  /**
   * 项目目录里的文件清单，给客户端的「`@` 提及」用。入参、出参与 `state` 那两档照旧版逐格同形
   * （`reference/agents/packages/host/src/modules/api/workspace.ts:56-70`），名字也是旧版的那个。
   *
   * 这件事只能在宿主做：客户端在远端，读不到那台机器的盘。回的是相对 `cwd` 的路径（正斜杠、
   * 字典序、最多 500 条），`query` 给了就按子串筛（大小写不敏感，比对相对路径）—— 客户端每敲一个
   * 字母问一次，筛在这儿省掉的是整份清单过 wire。
   *
   * 第一次问只回 `{ state: "scanning", files: [] }`：走一棵树要几秒，`@` 菜单等不起。走完落进
   * 宿主那边的缓存（十几秒），这段时间里的问都是 `ready`，筛在缓存那一份上做、不重新扫盘。
   *
   * 只有路径，没有大小也没有内容：那份清单是给人挑的，挑中之后读哪个文件是下一步的事。
   */
  "workspace.files": procedure({
    kind: "query",
    input: z.object({ workspaceId: z.string().min(1), query: z.string().optional() }),
    output: z.object({
      // 第一次问回 `scanning`：走完落进宿主那边的缓存，下一次问就是 `ready`
      state: z.enum(["scanning", "ready"]),
      files: z.array(z.string()),
    }),
  }),
  /**
   * 刷新一个项目：按磁盘现状把这个项目的能力重读一遍，并把「这一趟实际看见什么」交回来。
   *
   * 三件事一次做完：重读盘上那三份（配置、定义、`mcp.json` 那几层）、对这个 `cwd` 跑一遍每个来源的
   * `discover`（技能四层、用户工具两层、`mcp.json` 五层）、交账。**MCP 那一侧只断不连**：那是
   * `McpSource.discover` 里既有的对账，这一层不另写一份。
   *
   * 它**不**重建会话、**不**中断在途那一轮、**不**叫醒没唤醒的会话：装配是每次唤醒现算的，所以
   * 「下一次装配看到新的东西」自动成立 —— 这正是新树比旧版省的那一层。也不为了刷一次而先造一个活物
   * （没人用过的目录，`live: false` 说清没有东西需要重装）。
   *
   * 是 `mutation` 而不是 `query`：它真的会断连接、真的会换掉内存里那三份。
   */
  "workspace.reload": procedure({
    kind: "mutation",
    input: z.object({ workspaceId: z.string().min(1) }),
    output: workspaceReloadOutput,
  }),
} as const;

export function workspaceHandlers(app: App): HandlersOf<typeof workspaceProcedures> {
  return {
    "workspace.list": () => app.workspaces.list(),

    /**
     * 认目录之前先看这个路径落在什么上面。
     * 这里会出什么错：路径不存在、或者是一个文件，同样能建出一行；客户端拿着这一行的 cwd 去起
     * 执行，失败句子说的是「找不到目录」，与真正的原因（交上来的路径本身就不对）隔了一层。
     */
    "workspace.ensure": ({ cwd, name }) => {
      const absolute = resolve(cwd);
      const stat = statSync(absolute, { throwIfNoEntry: false });
      if (stat === undefined || !stat.isDirectory()) {
        throw new HostError(
          "invalid-params",
          "cwd-not-directory",
          `建不了项目：交上来的路径「${absolute}」不是一个现成的目录`,
          { field: "cwd", value: cwd },
        );
      }
      return { workspace: app.workspaces.ensure(absolute, name) };
    },

    /**
     * 删一个项目：它名下的会话逐段删掉（走会话域那一条），再删项目行。
     * 磁盘上那个目录一个字节都不碰 —— 删的是「这个目录被当成一个项目」这件事，不是目录本身。
     * 项目不存在也算成功：`sessions` 是空数组，两个计数都是 0。
     */
    "workspace.remove": async ({ workspaceId }) => app.workspaces.remove(workspaceId),

    /** 改名：一行换一格，交回换完之后那一行（旧版也是交回整行，不只是一个 `ok`） */
    "workspace.rename": ({ workspaceId, name }) => ({
      workspace: app.workspaces.rename(workspaceId, name),
    }),

    /**
     * 文件清单：扫盘与缓存都在 `mentions.ts`，这一层只把它那两档折成线上的那一份。
     *
     * `scanning` 那一档照样带一个空 `files`（旧版 `workspace.ts:67-69` 就是这么折的）：出参形状
     * 只有一种，客户端不必按 `state` 分成两条读法。
     */
    "workspace.files": async ({ workspaceId, query }) => {
      const listed = await listMentionFiles(app, workspaceId, query);
      if (listed.state === "scanning") return { state: "scanning", files: [] };
      // 缓存那一份是只读的：出参是普通数组，这里拷一次（同 `host.diagnostics` 那一处的写法）
      return { state: "ready", files: [...listed.files] };
    },

    /**
     * 刷新：三件事（重读那三份、重新发现、交账）全在 `reload.ts`，这一层只把它的回执折成线上那一份。
     * 出参是普通数组（同 `workspace.files` 那一处）：领域那一侧交回来的是只读的一份，这里逐个拷一次。
     * 项目不存在就是 `not-found`：刷新一个不存在的项目等于替它凭空造一份能力。
     */
    "workspace.reload": async ({ workspaceId }) => {
      const report = await reloadWorkspace(app, workspaceId);
      return {
        ...report,
        errors: [...report.errors],
        sources: [...report.sources],
        disconnected: [...report.disconnected],
        changes: [...report.changes],
      };
    },
  };
}
