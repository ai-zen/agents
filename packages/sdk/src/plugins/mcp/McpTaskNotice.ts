/**
 * MCP 任务到了终态之后那一条通知：两把工具的名字、终态那三格、那一句话的文案，以及往哪一段会话
 * 的 inbox 投。
 *
 * 旧版这一份拆在两家：文案与端口形状在 `reference/agents/packages/sdk/src/scope/plugins/mcp/
 * mcpTaskNotice.ts`，投递本身在 `reference/agents/packages/host/src/modules/agent/mcp-task-notice.ts`
 * （那边要往宿主的会话表里找活物，SDK 手上没有表）。本仓的会话域就在 SDK 里（`App.sessions`），
 * 所以两半都在这一处落，桥只认 {@link McpTaskNoticePort} 这一格形状。
 */
import type { Sessions } from "../../session/Sessions.js";

/** 取任务结果那一条工具的名字：通知的正文里要写出它，模型才知道去哪儿取 */
export const GET_MCP_TASK_RESULT_TOOL = "get_mcp_task_result";

/** 取消任务那一条工具的名字 */
export const CANCEL_MCP_TASK_TOOL = "cancel_mcp_task";

/** 任务的终态：到这三格才算结束，才有「结果可以取了」这回事 */
export type McpTaskTerminalStatus = "completed" | "failed" | "cancelled";

/** 一条任务到了终态时要投进 inbox 的事实（没有一句话文案：文案由 {@link noticeText} 一处出） */
export interface McpTaskNotice {
  /** 服务器名（配置里的那个 id） */
  readonly server: string;
  /** 服务器给的任务 id */
  readonly taskId: string;
  /** 终态 */
  readonly status: McpTaskTerminalStatus;
  /** 服务器随状态给的一句说明（它没给就没有这一格） */
  readonly statusMessage?: string;
}

/**
 * 任务状态通知的投递口。
 *
 * 桥那一侧只答得出「哪个任务在哪个服务器上到了哪一格」，它不知道发起那次调用的会话还在不在 ——
 * 那是会话域的事实。所以这里只留一个方法，投递（含丢弃）落在 {@link createSessionNoticePort}。
 */
export interface McpTaskNoticePort {
  /**
   * 把一条终态通知投进那段会话的 inbox。
   *
   * 返回 `false` 表示那段会话已经不在了（没有活物），这条通知被丢掉了 —— 投递不唤醒、不建行。
   */
  deliver(sessionId: string, notice: McpTaskNotice): Promise<boolean>;
}

/**
 * 投递口：往发起那次调用的那段会话的 inbox 投一条高优先级消息。
 *
 * 走的是会话域自己那两个口（`Sessions.get` 取活物、`Session.push` 入队），与 `Sessions.post()`
 * 进队列那一步是同一条路（`session/Sessions.ts:648` 的 `session.push`）—— 不另造一条投递路，
 * 落库与推给客户端仍由观察者照旧去做（`Session.attach` 那一份）。
 *
 * 为什么不用 `Sessions.post()`：那一条的 `source` 固定是 `{ kind: "agent", label: 发起方名字 }`，
 * 而这条消息的来源是宿主自己代一台 MCP 服务器说话（旧版 `mcp-task-notice.ts:44-46` 的
 * `{ kind: "system", label: \`mcp:${server}\` }`），`from` 那一段也不存在 —— 它不是哪段会话说的。
 *
 * 高优先级是判据不是口味：这条通知说的是「你等的那个任务已经有结论了」，而等它的一方常常正在
 * 轮询（`sleep` / `get_mcp_task_result`），内循环只在工具边界取 `high` 那一批
 * （`session/Sessions.ts:621-624` 与旧版 `mcp-task-notice.ts:52-56` 同一个理由）。
 */
export function createSessionNoticePort(sessions: Sessions): McpTaskNoticePort {
  return {
    async deliver(sessionId, notice) {
      const live = sessions.get(sessionId);
      // 两档「没有」合成同一句：那一段没唤醒 / 已经不在，或者装配那一天就没起来（模型解析不出来等）。
      // 后一档由 `liveIfAssembled` 接住、原因另记一行；这里这一行只说「这条通知没送到」。
      // 不分开的话，一行里既说通知丢了又说装配失败了，读起来像是投递那一步出的错
      const session =
        live === undefined
          ? undefined
          : await sessions.liveIfAssembled(
              sessionId,
              live,
              "its task notice cannot be delivered (there is nothing to take it)",
            );
      // 装配没成的那一段也是「没有 agent」：一条服务器推来的通知不该把一段死会话叫起来，丢掉并留一行
      if (session === undefined) {
        warn(
          `MCP task "${notice.taskId}" of "${notice.server}" ended, but session "${sessionId}" ` +
            `that started it is gone; the notice is dropped`,
        );
        return false;
      }

      try {
        session.push({
          content: noticeText(notice),
          priority: "high",
          source: { kind: "system", label: `mcp:${notice.server}` },
        });
      } catch (cause) {
        // 队列已经不收件（这一段正在被收掉、或者输入闸关着）：同样只是一条没有去处的通知
        warn(
          `MCP task "${notice.taskId}" of "${notice.server}" could not be delivered to session ` +
            `"${sessionId}" (${describe(cause)}); the notice is dropped`,
        );
        return false;
      }
      return true;
    },
  };
}

/**
 * 那一句话本身（旧版 `mcpTaskNotice.ts:44-51` 的同一份）。
 *
 * 用词对齐 `call_mcp_tool` 交回句柄时说的那几句：任务、id、用哪一把、带哪两个参数。只有
 * `completed` 才说「去哪儿取」——其余两格没有结果可取。
 */
export function noticeText(notice: McpTaskNotice): string {
  const head = `MCP task ${notice.taskId} on "${notice.server}" ${notice.status}`;
  const reason = notice.statusMessage === undefined ? "" : `: ${notice.statusMessage}`;
  if (notice.status !== "completed") return `${head}${reason}.`;

  return (
    `${head}${reason}. ` +
    `Get the result with ${GET_MCP_TASK_RESULT_TOOL} and the arguments ` +
    `{"server":"${notice.server}","task_id":"${notice.taskId}"}.`
  );
}

/** 记一句：与 `plugins/mcp/McpConnections.ts` 末尾那个 `warn` 同一处口径（一句，不铺栈） */
function warn(line: string): void {
  process.stderr.write(`[mcp] ${line}\n`);
}

function describe(cause: unknown): string {
  if (cause instanceof Error) return cause.message;
  return String(cause);
}
