import type { App } from "../../app/App.js";
import type { Translator } from "../../app/translator/index.js";
import { describe, textOf } from "../../app/document.js";

export type ReloadDeps = Pick<
  App,
  "sessions" | "notices" | "events" | "agents" | "log" | "translator"
>;

export const AGENT_RELOADED_NOTICE_CODE = "agent-reloaded";

export async function reloadDefinition(app: ReloadDeps, agent_id: string): Promise<string[]> {
  const reloaded: string[] = [];
  const document = app.agents.document(agent_id);

  for (const row of app.sessions.list()) {
    if (row.agent_id !== agent_id) continue;

    if (app.sessions.get(row.id) === undefined) continue;

    try {
      app.notices.push({
        level: "warning",
        code: AGENT_RELOADED_NOTICE_CODE,
        session_id: row.id,

        duration_ms: null,
        message: reloadNoticeText(document, app.translator.at({ workspace_id: row.workspace_id })),
      });
      const restarted = await app.sessions.restart(row.id, { tool_change: "refresh" });
      if (restarted !== undefined) reloaded.push(row.id);
    } catch (cause) {
      app.log.warn(
        app.translator.t("无法为会话「{session_id}」重新加载助手定义「{agent_id}」：{why}", {
          session_id: row.id,
          agent_id,
          why: describe(cause),
        }),
      );
    }
  }

  announce(app, agent_id, reloaded);
  return reloaded;
}

function announce(app: ReloadDeps, agent_id: string, reloaded: readonly string[]): void {
  try {
    app.events.emit({
      name: "agents.changed",
      agent_id,
      reloaded: reloaded.length,
      session_ids: [...reloaded],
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
