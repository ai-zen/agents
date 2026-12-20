import type { App } from "../../app/App.js";
import type { Translator } from "../translator/index.js";
import { describe, textOf } from "../../app/document.js";

export type ReloadDeps = Pick<
  App,
  "sessions" | "notices" | "events" | "definitions" | "log" | "translator"
>;

export const DEFINITION_RELOADED_NOTICE_CODE = "definition_reloaded";

export async function reloadDefinition(app: ReloadDeps, agentId: string): Promise<string[]> {
  const reloaded: string[] = [];
  const document = app.definitions.document(agentId);

  for (const row of app.sessions.list()) {
    if (row.agentId !== agentId) continue;

    if (app.sessions.get(row.id) === undefined) continue;

    try {
      app.notices.push({
        level: "warning",
        code: DEFINITION_RELOADED_NOTICE_CODE,
        sessionId: row.id,

        durationMs: null,
        message: reloadNoticeText(document, app.translator.at({ workspaceId: row.workspaceId })),
      });
      const restarted = await app.sessions.restart(row.id);
      if (restarted !== undefined) reloaded.push(row.id);
    } catch (cause) {
      app.log.warn(
        `Cannot reload the definition "${agentId}" for session "${row.id}": ${describe(cause)}`,
      );
    }
  }

  announce(app, agentId, reloaded);
  return reloaded;
}

function announce(app: ReloadDeps, agentId: string, reloaded: readonly string[]): void {
  try {
    app.events.emit({
      name: "definitions.changed",
      agentId,
      reloaded: reloaded.length,
      sessionIds: [...reloaded],
    });
  } catch (cause) {
    app.log.warn(`A subscriber of "definitions.changed" threw: ${describe(cause)}`);
  }
}

function reloadNoticeText(document: Record<string, unknown> | undefined, t: Translator): string {
  const name = document === undefined ? undefined : textOf(document.name);
  if (name === undefined || name === "") {
    return t(
      "助手定义已更新，本会话将按新定义重新加载：正在运行的回合会中断，已排队的消息会保留，重新加载后继续运行。新的提示词只对之后新建的会话生效，本会话的提示词保持不变。",
    );
  }
  return t(
    "助手定义「{name}」已更新，本会话将按新定义重新加载：正在运行的回合会中断，已排队的消息会保留，重新加载后继续运行。新的提示词只对之后新建的会话生效，本会话的提示词保持不变。",
    { name },
  );
}
