import type { Log } from "../../app/ports.js";
import type { Translator } from "../../app/translator/index.js";

import type { AcpUpdate } from "./dialect.js";
import { recordOf } from "./record.js";
import { SessionScoped } from "./scoped.js";

export interface AcpNoticeUpdate {
  readonly sessionUpdate: "notice";
  readonly severity: string;

  readonly title: string;

  readonly _meta: { readonly code: string; readonly noticeId: string };
}

export interface AcpSessionInfoUpdate {
  readonly sessionUpdate: "session_info_update";
  readonly title?: string;
  readonly updatedAt?: string;
}

export interface SessionInfo {
  readonly title?: string;
  readonly updatedAt?: string;
}

export function acpStandardUpdatesOf(update: unknown, t: Translator, log: Log): AcpUpdate[] {
  const record = recordOf(update);
  if (record === undefined) return [];
  const kind = record["sessionUpdate"];
  if (kind === "_notice") return noticeUpdatesOf(record, t, log);
  if (kind === "_session") return sessionUpdatesOf(record);
  return [];
}

function noticeUpdatesOf(record: Record<string, unknown>, t: Translator, log: Log): AcpUpdate[] {
  const notice = recordOf(record["notice"]);
  if (notice === undefined) return [];
  const severity = severityOf(notice["level"]);
  const message = notice["message"];
  const code = notice["code"];
  const noticeId = notice["id"];

  if (
    severity === undefined ||
    typeof message !== "string" ||
    typeof code !== "string" ||
    typeof noticeId !== "string"
  ) {
    return [];
  }
  if (message === "") {
    log.warn(
      t('[acp] a notice with no message cannot go out as an ACP notice (code "{code}")', { code }),
    );
    return [];
  }
  return [
    {
      sessionUpdate: "notice",
      severity,
      title: message,
      _meta: { code, noticeId },
    },
  ];
}

function severityOf(level: unknown): string | undefined {
  if (level === "info" || level === "warning" || level === "error") return level;
  return level === "success" ? "info" : undefined;
}

function sessionUpdatesOf(record: Record<string, unknown>): AcpUpdate[] {
  const session = recordOf(record["session"]);
  if (session === undefined) return [];
  const info = sessionInfoOf(session);
  if (info.title === undefined && info.updatedAt === undefined) return [];
  return [{ sessionUpdate: "session_info_update", ...info }];
}

function sessionInfoOf(row: Record<string, unknown>): SessionInfo {
  const name = row["name"];
  const updated_at = row["updated_at"];
  return {
    ...(typeof name === "string" && name !== "" ? { title: name } : {}),

    ...(typeof updated_at === "number" ? { updatedAt: new Date(updated_at).toISOString() } : {}),
  };
}

export class SessionInfos extends SessionScoped<SessionInfo> {
  advance(session_id: string, info: SessionInfo): boolean {
    const last = this.get(session_id);
    if (last !== undefined && last.title === info.title && last.updatedAt === info.updatedAt) {
      return false;
    }
    this.set(session_id, { ...info });
    return true;
  }
}
