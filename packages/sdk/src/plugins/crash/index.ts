import { join } from "node:path";

import type { AgentNS } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import type { AppEvent } from "../../app/events.js";
import { describe, textOf } from "../../app/document.js";
import { writeCrashDump, type CrashErrorCells } from "./CrashDump.js";

export type { CrashDumpInput, CrashErrorCells } from "./CrashDump.js";

export const CRASH_DUMP_NOTICE_CODE = "crash-dump";

const CRASH_DIR = join("logs", "crash");

export class CrashPlugin implements Plugin {
  readonly id = "crash";

  install(app: App): void {
    app.on("session.agentFailed", (event) => {
      const session_id = textOf(event.session_id);
      if (session_id === undefined) return;

      void app.sessions
        .liveOf(session_id, "its crash dump could not be written")
        .then((session) => {
          if (session !== undefined)
            return captured(app, session_id, session.agent.messages, event);
          return undefined;
        });
    });
  }
}

async function captured(
  app: App,
  session_id: string,
  messages: readonly AgentNS.Message[],
  event: AppEvent,
): Promise<void> {
  const dir = join(app.paths.generationDir, CRASH_DIR);
  let file: string;
  try {
    file = await writeCrashDump(
      {
        dir,
        session_id,
        messages,
        error: liveErrorOf(messages, event) ?? errorCellsOf(event),
      },
      app.clock,
    );
  } catch (cause) {
    app.log.error(
      app.translator.t(
        'Cannot write the crash dump of session "{session_id}" under "{dir}": {why}',
        {
          dir,
          session_id,
          why: describe(cause),
        },
      ),
    );
    return;
  }
  await announce(app, session_id, file);
}

async function announce(app: App, session_id: string, file: string): Promise<void> {
  try {
    const current = await app.sessions.row(session_id);
    if (current === undefined) return;

    for (const previous of await app.notices.list(session_id)) {
      if (previous.code !== CRASH_DUMP_NOTICE_CODE) continue;
      await app.notices.clearOne(previous.id);
    }

    const t = app.translator.at({ workspace_id: current.workspace_id });
    await app.notices.push({
      level: "warning",
      code: CRASH_DUMP_NOTICE_CODE,
      session_id,

      duration_ms: null,
      message: t(
        "The session encountered an error; a crash capture was written to {path}, containing the messages at the time of the failure and the error.",
        {
          path: file,
        },
      ),
    });
  } catch (cause) {
    app.log.error(
      app.translator.t('Cannot report the crash dump "{file}" of session "{session_id}": {why}', {
        file,
        session_id,
        why: describe(cause),
      }),
    );
  }
}

function errorCellsOf(event: AppEvent): CrashErrorCells {
  const code = event.code;
  const reason = event.reason;
  return {
    code: typeof code === "string" ? code : null,
    message: textOf(reason) ?? null,
    message_id: textOf(event.message_id) ?? null,
  };
}

function liveErrorOf(messages: readonly AgentNS.Message[], event: AppEvent): Error | undefined {
  const message_id = textOf(event.message_id);
  if (message_id === undefined) return undefined;
  const found = messages.find((message) => message.id === message_id)?.error;
  return found instanceof Error ? found : undefined;
}
