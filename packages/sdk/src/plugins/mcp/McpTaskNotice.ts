import { describe } from "../../app/document.js";
import { passThrough, type Translator } from "../../modules/translator/index.js";
import type { Log } from "../../app/ports.js";
import type { Sessions } from "../../modules/session/Sessions.js";

export const GET_MCP_TASK_RESULT_TOOL = "get_mcp_task_result";

export const CANCEL_MCP_TASK_TOOL = "cancel_mcp_task";

export type McpTaskTerminalStatus = "completed" | "failed" | "cancelled";

export interface McpTaskNotice {
  readonly server: string;

  readonly taskId: string;

  readonly status: McpTaskTerminalStatus;

  readonly statusMessage?: string;
}

export interface McpTaskNoticePort {
  deliver(sessionId: string, notice: McpTaskNotice): Promise<boolean>;
}

export function createSessionNoticePort(
  sessions: Sessions,
  log: Log,
  t: Translator = passThrough,
): McpTaskNoticePort {
  return {
    async deliver(sessionId, notice) {
      const live = sessions.get(sessionId);

      const session =
        live === undefined
          ? undefined
          : await sessions.liveIfAssembled(
              sessionId,
              live,
              t("它的任务通知无法送达（没有收下它的一方）"),
            );

      if (session === undefined) {
        log.warn(
          t(
            "[mcp] 「{server}」的 MCP 任务「{taskId}」已结束，但发起它的会话「{sessionId}」已不在；通知被丢弃",
            { server: notice.server, taskId: notice.taskId, sessionId },
          ),
        );
        return false;
      }

      try {
        session.push({
          content: noticeText(notice, t),
          priority: "high",
          source: { kind: "system", label: `mcp:${notice.server}` },
        });
      } catch (cause) {
        log.warn(
          t(
            "[mcp] 「{server}」的 MCP 任务「{taskId}」的通知无法送达会话「{sessionId}」（{why}）；通知被丢弃",
            { server: notice.server, taskId: notice.taskId, sessionId, why: describe(cause) },
          ),
        );
        return false;
      }
      return true;
    },
  };
}

function noticeText(notice: McpTaskNotice, t: Translator): string {
  const head = t("「{server}」上的 MCP 任务 {taskId} {status}", {
    server: notice.server,
    taskId: notice.taskId,
    status: notice.status,
  });
  const reason = notice.statusMessage === undefined ? "" : `：${notice.statusMessage}`;
  if (notice.status !== "completed") return `${head}${reason}${t("。")}`;

  return (
    `${head}${reason}${t("。")}` +
    t('用 {tool} 取回结果，参数为 {"server":"{server}","task_id":"{taskId}"}。', {
      tool: GET_MCP_TASK_RESULT_TOOL,
      server: notice.server,
      taskId: notice.taskId,
    })
  );
}
