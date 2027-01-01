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
      const session = await sessions.liveOf(
        session_id,
        t("its task notice cannot be delivered (there is nothing to take it)"),
      );

      if (session === undefined) {
        log.warn(
          t(
            '[mcp] MCP task "{task_id}" of "{server}" ended, but session "{session_id}" that started it is gone; the notice is dropped',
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
            '[mcp] MCP task "{task_id}" of "{server}" could not be delivered to session "{session_id}" ({why}); the notice is dropped',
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
  const params = {
    server: notice.server,
    task_id: notice.task_id,
    status: notice.status,
  };
  const prefix =
    notice.statusMessage === undefined
      ? t('MCP task {task_id} on "{server}" {status}.', params)
      : t('MCP task {task_id} on "{server}" {status}: {statusMessage}.', {
          ...params,
          statusMessage: notice.statusMessage,
        });
  if (notice.status !== "completed") return prefix;

  return (
    prefix +
    t('Get the result with {tool} and the arguments {"server":"{server}","task_id":"{task_id}"}.', {
      tool: GET_MCP_TASK_RESULT_TOOL,
      server: notice.server,
      task_id: notice.task_id,
    })
  );
}
