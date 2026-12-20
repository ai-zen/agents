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
              "its task notice cannot be delivered (there is nothing to take it)",
            );

      if (session === undefined) {
        log.warn(
          `[mcp] MCP task "${notice.taskId}" of "${notice.server}" ended, but session "${sessionId}" ` +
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

        log.warn(
          `[mcp] MCP task "${notice.taskId}" of "${notice.server}" could not be delivered to session ` +
            `"${sessionId}" (${describe(cause)}); the notice is dropped`,
        );
        return false;
      }
      return true;
    },
  };
}

function noticeText(notice: McpTaskNotice): string {
  const head = `MCP task ${notice.taskId} on "${notice.server}" ${notice.status}`;
  const reason = notice.statusMessage === undefined ? "" : `: ${notice.statusMessage}`;
  if (notice.status !== "completed") return `${head}${reason}.`;

  return (
    `${head}${reason}. ` +
    `Get the result with ${GET_MCP_TASK_RESULT_TOOL} and the arguments ` +
    `{"server":"${notice.server}","task_id":"${notice.taskId}"}.`
  );
}

function describe(cause: unknown): string {
  if (cause instanceof Error) return cause.message;
  return String(cause);
}
