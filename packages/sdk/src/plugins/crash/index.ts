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
      const sessionId = textOf(event.sessionId);
      if (sessionId === undefined) return;

      const live = app.sessions.get(sessionId);
      if (live === undefined) return;

      void live.then(
        (session) => captured(app, sessionId, session.agent.messages, event),
        () => undefined,
      );
    });
  }
}

async function captured(
  app: App,
  sessionId: string,
  messages: readonly AgentNS.Message[],
  event: AppEvent,
): Promise<void> {
  const dir = join(app.paths.generationDir, CRASH_DIR);
  let file: string;
  try {
    file = await writeCrashDump(
      {
        dir,
        sessionId,
        messages,
        error: liveErrorOf(messages, event) ?? errorCellsOf(event),
      },
      app.clock,
    );
  } catch (cause) {
    app.log.error(
      app.translator.t("无法在「{dir}」下写入会话「{sessionId}」的错误现场：{why}", {
        dir,
        sessionId,
        why: describe(cause),
      }),
    );
    return;
  }
  announce(app, sessionId, file);
}

function announce(app: App, sessionId: string, file: string): void {
  try {
    const current = app.sessions.row(sessionId);
    if (current === undefined) return;

    for (const previous of app.notices.list(sessionId)) {
      if (previous.code !== CRASH_DUMP_NOTICE_CODE) continue;
      app.notices.clearOne(previous.id);
    }

    const t = app.translator.at({ workspaceId: current.workspaceId });
    app.notices.push({
      level: "warning",
      code: CRASH_DUMP_NOTICE_CODE,
      sessionId,

      durationMs: null,
      message: t("会话发生错误，错误现场已写入 {path}：其中包含出错时的消息与错误信息。", {
        path: file,
      }),
    });
  } catch (cause) {
    app.log.error(
      app.translator.t("无法上报会话「{sessionId}」的错误现场「{file}」：{why}", {
        file,
        sessionId,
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
    messageId: textOf(event.messageId) ?? null,
  };
}

function liveErrorOf(messages: readonly AgentNS.Message[], event: AppEvent): Error | undefined {
  const messageId = textOf(event.messageId);
  if (messageId === undefined) return undefined;
  const found = messages.find((message) => message.id === messageId)?.error;
  return found instanceof Error ? found : undefined;
}
