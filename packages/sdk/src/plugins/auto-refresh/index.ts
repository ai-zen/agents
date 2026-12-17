/**
 * 插件包：自动刷新的**时机**（`ACCEPTANCE.md` 5.19）。
 *
 * `TRD.md` §5.4 把这件事切成两半：**刷新之后重装活着的会话**是核心行为（`Sessions.reassemble`，由
 * `workspace/reload.ts` 的最后一拍调），否则刷一次只对「下一次唤醒」有效，而那一次可能永远不来；
 * **「什么时候自动刷新」**才归插件 —— 这一颗就是后者。它自己一个字节的发现逻辑都不写：读盘、重装、
 * 交账全在 `reloadWorkspace` 那一处，这里只决定「叫不叫它」。
 *
 * 三档（盘上那一格 `autoRefreshTools`，出厂写在内循环开头）：
 *
 * | 档 | 挂在哪一档 | 往目录里放了工具 / 技能 / MCP 之后，模型什么时候看见 |
 * |---|---|---|
 * | `inner-loop-start` | `app.pipeline("innerLoopStart")` | 这一次回答里的下一次请求就看见（含工具回合的空档）；出厂默认 |
 * | `outer-loop-start` | `app.pipeline("outerLoopStart")` | 下一次被叫起来才看见；一批只刷一次，开销最小 |
 * | `off` | 不刷 | 只有人点了「重新加载」才生效（过程 `workspace.reload` 那条路） |
 *
 * **代价（一件事实，不是取舍的辩护）**：`inner-loop-start` 这一档每发一次请求之前都调一次
 * `reloadWorkspace`，而那是一次真读盘 —— 配置一份、定义一整个目录、五层 `mcp.json`、四层技能目录、
 * 两层工具目录。旧版那一颗的缺省档就是它（`reference/agents/packages/sdk/src/agent-plugins/` 里 `when`
 * 缺省那一行写着 `inner-loop-start`），所以这一档是行为守恒；嫌它贵的宿主在 `config.json` 里写
 * `outer-loop-start` 或 `off` 就换成那两档。
 *
 * **两档的中间件都挂着，档位在派发那一刻现读**，理由是一条时序事实：`install(app)` 跑在
 * `App.start()` 之前（`packages/host/src/index.ts` 的 `assemble` 装完插件才 `app.start()`，
 * 见 `packages/host/src/cli.ts` 的 `serve`），而配置是 `App.start()` 里 `config.reload()` 才读进来的 ——
 * 装配那一刻 `app.config.read()` 还是一张空表。在 `install` 里定档，等于永远读到「没有这一格」，
 * 用户手写进 `config.json` 的 `off` 会被静默当成出厂档。现读还有第二个好处：`/reload` 与
 * `config.update` 都会把盘上那份重新读进内存，改完档位不必重启宿主。
 *
 * 配置那一格今天只能由人直接编辑 `settings.json` 写进去：`settings.set` 收的键是登记里的，而这一格
 * 界面上那一行是那一条登记长出来的（`cells.ts`）。那一格归这一颗（`install` 里那一句
 * `app.settings.register`）：装了这一颗才有那一格，不装就不在设置对象里。
 *
 * 一段会话的两个请求挨着来时，两次 `reloadWorkspace` 同一个 `cwd` 会交错读盘，而来源那几张表按目录
 * 记 —— 两趟交错时先 `forget` 再 `discover` 那两步会插进彼此半路，落下的那一份是谁的说不准。
 * 所以这里按 `workspaceId`（一个 `cwd` 就是一行项目，
 * `Workspaces.ensure` 那一处归一化过）挂一张「正在刷」表：第二趟等第一趟那一句的结果，不并行跑两趟
 * 同样的事；刷完就摘，表里只留「此刻正在刷的那几个项目」，不随项目数长上去。
 *
 * 它不 `provide`（没有模块服务）、不 `routes.register`（没有线上过程）、不 `on`（不观察任何事实）：
 * 只占 `TRD.md` §6.1 四样口里的「干预」那一列。
 */
import type { Agent } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { reloadWorkspace, type WorkspaceReloadReport } from "../../workspace/reload.js";
import {
  AUTO_REFRESH_CELL,
  AUTO_REFRESH_TIERS,
  autoRefreshSetting,
  type AutoRefreshTier,
} from "./cells.js";

// 三档取值、那一格的名字与默认值都在 `cells.ts`：这一颗既是那一格的登记方，也是它的读者
export { AUTO_REFRESH_TIERS } from "./cells.js";
export type { AutoRefreshTier } from "./cells.js";

export const autoRefresh: Plugin = {
  id: "auto-refresh",
  install(app: App): void {
    // 这一格归这一颗（`app/settings` 的 `register`）：不装这一颗，它就不在设置对象里
    app.settings.register(autoRefreshSetting);
    const tierOf = tierReader(app);
    const refresher = createRefresher(app);

    // 内循环开始（每一次请求之前）：`innerLoopStart` 是内核那一档 `onInnerLoopStart`
    app.pipeline("innerLoopStart").use(async (ctx, next) => {
      const tier = await tierOf(ctx.agent);
      if (tier === "inner-loop-start") await refreshOne(app, refresher, ctx.agent);
      // 不返回判决：这一档能拒（内核把非 `undefined` 当拒绝），而刷新不是判据 —— 放行交给下一道
      return await next();
    });

    // 外循环开始（这一批事件的开头）：`outerLoopStart` 是内核那一档 `onOuterLoopStart`
    app.pipeline("outerLoopStart").use(async (ctx, next) => {
      const tier = await tierOf(ctx.agent);
      if (tier === "outer-loop-start") await refreshOne(app, refresher, ctx.agent);
      return await next();
    });
  },
};

/** 一张「正在刷」表：一个项目一句 promise，后来的那几趟拿的是同一句 */
interface Refresher {
  /** 刷一个项目：已经在刷就等那一趟的结果，不再开第二趟 */
  refresh(workspaceId: string): Promise<void>;
}

/**
 * 造那张表。键是 `workspaceId`：`Workspaces.ensure` 按 `cwd` 归一化（`resolve` 之后才 `byCwd`），
 * 所以同一个目录只有一个 id，这与「按 cwd 去重」是同一件事 —— 刷的对象本来就是一行项目。
 */
function createRefresher(app: App): Refresher {
  const inflight = new Map<string, Promise<WorkspaceReloadReport>>();

  return {
    async refresh(workspaceId: string): Promise<void> {
      const running = inflight.get(workspaceId);
      if (running !== undefined) {
        // 第二趟等第一趟：这一趟读到的盘与那一趟是同一份，重跑一次只是把同一件事再做一遍
        await running;
        return;
      }
      const started = reloadWorkspace(app, workspaceId);
      inflight.set(workspaceId, started);
      try {
        await started;
      } finally {
        // 认一下是不是自己那一句再摘：中途摘会让第三趟又开一趟，而第一趟还在读
        if (inflight.get(workspaceId) === started) inflight.delete(workspaceId);
      }
    },
  };
}

/**
 * 这一段会话所在的那个项目刷一遍。
 *
 * 两处「没有项目可刷」都是事实而不是缺格：一次性执行体与子代理身上没有 `sessionId`
 * （`AgentContext.sessionId` 是可选的，它们与某一段会话无关）；行的 `workspaceId` 取不到时那一段
 * 会话刚刚被删掉。两种情况下这一趟什么都不刷 —— 没有项目，也就没有盘上的能力要重读。
 */
async function refreshOne(
  app: Pick<App, "sessions">,
  refresher: Refresher,
  agent: Agent,
): Promise<void> {
  const sessionId = agent.sessionId;
  if (sessionId === undefined) return;
  const workspaceId = app.sessions.row(sessionId)?.workspaceId;
  if (workspaceId === undefined) return;
  await refresher.refresh(workspaceId);
}

/**
 * 现读档位的那一格：每一趟派发读一次，按**这一段会话所属那个项目**那一层合成（`TRD.md` §18）。
 *
 * 为什么每一趟派发都读一遍盘（`forWorkspace`）：档位本来就是一格「手改文件就变」的东西（文件头的
 * 那段注释已经写明它只能在 `settings.json` 里改）。一个项目把档位改成 `off`，同一台宿主上的另一个
 * 项目不用跟着换 —— 两者各读各的那一份；没有项目语境（一次性执行体、行已经不在）读的是数据根那一层。
 *
 * 这一格里没有归一、也没有回落：值不合法时那一格按登记里的默认生效、并点名一次，那是设置那一域的
 * 事（`settings/Settings.ts`）；这里拿到的永远是一档。改完档位不必重启宿主 —— 写入那一趟把那一份文件
 * 重读一遍，而这里每次派发又读一次。
 */
function tierReader(
  app: Pick<App, "settings" | "sessions">,
): (agent: Agent) => Promise<AutoRefreshTier> {
  return async (agent: Agent) => {
    const sessionId = agent.sessionId;
    const workspaceId = sessionId === undefined ? undefined : app.sessions.row(sessionId)?.workspaceId;
    const view =
      workspaceId === undefined ? app.settings : await app.settings.forWorkspace(workspaceId);
    return view.read<AutoRefreshTier>(AUTO_REFRESH_CELL);
  };
}
