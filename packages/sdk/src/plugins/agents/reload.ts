import type { App } from "../../app/App.js";
import type { Translator } from "../../app/translator/index.js";
import { describe, textOf } from "../../app/document.js";
import { emitFact } from "../../app/events.js";

export type ReloadDeps = Pick<
  App,
  "sessions" | "notices" | "events" | "agents" | "log" | "translator"
>;

export const AGENT_RELOADED_NOTICE_CODE = "agent-reloaded";

export async function reloadDefinition(app: ReloadDeps, agent_id: string): Promise<string[]> {
  const reloaded: string[] = [];
  const document = app.agents.document(agent_id);

  for (const row of await app.sessions.list()) {
    if (row.agent_id !== agent_id) continue;

    if (app.sessions.get(row.id) === undefined) continue;

    try {
      await app.notices.push({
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
        app.translator.t(
          'Cannot reload the definition "{agent_id}" for session "{session_id}": {why}',
          {
            session_id: row.id,
            agent_id,
            why: describe(cause),
          },
        ),
      );
    }
  }

  emitFact(app.events, {
    name: "agents.changed",
    agent_id,
    reloaded: reloaded.length,
    session_ids: [...reloaded],
  });
  return reloaded;
}

function reloadNoticeText(document: Record<string, unknown> | undefined, t: Translator): string {
  const name = document === undefined ? undefined : textOf(document.name);
  if (name === undefined || name === "") {
    return t(
      "The agent definition has been updated and this session will be reloaded with the new definition: the running round will be interrupted; queued messages are kept and will continue after the reload. The new prompt applies only to sessions created afterwards; this session keeps its current prompt.",
    );
  }
  return t(
    'The agent definition "{name}" has been updated and this session will be reloaded with the new definition: the running round will be interrupted; queued messages are kept and will continue after the reload. The new prompt applies only to sessions created afterwards; this session keeps its current prompt.',
    { name },
  );
}
