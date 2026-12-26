import type { App } from "../../app/App.js";
import type { Translator } from "../../app/translator/index.js";
import { describe, textOf } from "../../app/document.js";

export type ReloadDeps = Pick<
  App,
  "sessions" | "notices" | "events" | "agents" | "log" | "translator"
>;

export const AGENT_RELOADED_NOTICE_CODE = "agent-reloaded";

export async function reloadDefinition(app: ReloadDeps, agentId: string): Promise<string[]> {
  const reloaded: string[] = [];
  const document = app.agents.document(agentId);

  for (const row of app.sessions.list()) {
    if (row.agentId !== agentId) continue;

    if (app.sessions.get(row.id) === undefined) continue;

    try {
      app.notices.push({
        level: "warning",
        code: AGENT_RELOADED_NOTICE_CODE,
        sessionId: row.id,

        durationMs: null,
        message: reloadNoticeText(document, app.translator.at({ workspaceId: row.workspaceId })),
      });
      const restarted = await app.sessions.restart(row.id, { toolChange: "refresh" });
      if (restarted !== undefined) reloaded.push(row.id);
    } catch (cause) {
      app.log.warn(
        app.translator.t("无法为会话「{sessionId}」重新加载助手定义「{agentId}」：{why}", {
          sessionId: row.id,
          agentId,
          why: describe(cause),
        }),
      );
    }
  }

  announce(app, agentId, reloaded);
  return reloaded;
}

function announce(app: ReloadDeps, agentId: string, reloaded: readonly string[]): void {
  try {
    app.events.emit({
      name: "agents.changed",
      agentId,
      reloaded: reloaded.length,
      sessionIds: [...reloaded],
    });
  } catch (cause) {
    app.log.warn(
      app.translator.t("「agents.changed」的一个订阅者抛错：{why}", { why: describe(cause) }),
    );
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
