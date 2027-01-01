import { describe } from "../../app/document.js";
import { passThrough, type Translator } from "../../app/translator/index.js";
import type { Log } from "../../app/ports.js";
import type { Sessions } from "../session/Sessions.js";

export const GET_MCP_TASK_RESULT_TOOL = "get_mcp_task_result";

export const CANCEL_MCP_TASK_TOOL = "cancel_mcp_task";

export type McpTaskTerminalStatus = "completed" | "failed" | "cancelled";

export interface McpTaskNotice {
  readonly server: string;

  readonly task_id: string;

  readonly status: McpTaskTerminalStatus;

  readonly statusMessage?: string;
}

export interface McpTaskNoticePort {
  deliver(session_id: string, notice: McpTaskNotice): Promise<boolean>;
}

export function createSessionNoticePort(
  sessions: Sessions,
  log: Log,
  t: Translator = passThrough,
): McpTaskNoticePort {
  return {
    async deliver(session_id, notice) {
      const live = sessions.get(session_id);

      const session =
        live === undefined
          ? undefined
          : await sessions.liveIfAssembled(
              session_id,
              live,
              t("它的任务通知无法送达（没有收下它的一方）"),
            );

      if (session === undefined) {
        log.warn(
          t(
            "[mcp] 「{server}」的 MCP 任务「{task_id}」已结束，但发起它的会话「{session_id}」已不在；通知被丢弃",
            { server: notice.server, task_id: notice.task_id, session_id },
          ),
        );
        return false;
      }

      try {
        await session.push({
          content: noticeText(notice, t),
          priority: "high",
          source: { kind: "tool", label: `mcp:${notice.server}` },
        });
      } catch (cause) {
        log.warn(
          t(
            "[mcp] 「{server}」的 MCP 任务「{task_id}」的通知无法送达会话「{session_id}」（{why}）；通知被丢弃",
            { server: notice.server, task_id: notice.task_id, session_id, why: describe(cause) },
          ),
        );
        return false;
      }
      return true;
    },
  };
}

function noticeText(notice: McpTaskNotice, t: Translator): string {
  const head = t("「{server}」上的 MCP 任务 {task_id} {status}", {
    server: notice.server,
    task_id: notice.task_id,
    status: notice.status,
  });
  const reason = notice.statusMessage === undefined ? "" : `：${notice.statusMessage}`;
  const prefix = `${head}${reason}${t("。")}`;
  if (notice.status !== "completed") return prefix;

  return (
    prefix +
    t('用 {tool} 取回结果，参数为 {"server":"{server}","task_id":"{task_id}"}。', {
      tool: GET_MCP_TASK_RESULT_TOOL,
      server: notice.server,
      task_id: notice.task_id,
    })
  );
}
