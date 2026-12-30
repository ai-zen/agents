import type { Log } from "../../app/ports.js";
import type { Translator } from "../../app/translator/index.js";

import type { AcpUpdate } from "./dialect.js";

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
  if (typeof update !== "object" || update === null) return [];
  const record = update as Record<string, unknown>;
  const kind = record["sessionUpdate"];
  if (kind === "_notice") return noticeUpdatesOf(record, t, log);
  if (kind === "_session") return sessionUpdatesOf(record);
  return [];
}

function noticeUpdatesOf(record: Record<string, unknown>, t: Translator, log: Log): AcpUpdate[] {
  const row = record["notice"];
  if (typeof row !== "object" || row === null) return [];
  const notice = row as Record<string, unknown>;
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
    log.warn(t("[acp] 没有正文的通知（code {code}）无法作为 ACP 通知发出", { code }));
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
  const session = record["session"];
  if (typeof session !== "object" || session === null) return [];
  const info = sessionInfoOf(session as Record<string, unknown>);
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

export class SessionInfos {
  private readonly sent = new Map<string, SessionInfo>();

  advance(session_id: string, info: SessionInfo): boolean {
    const last = this.sent.get(session_id);
    if (last !== undefined && last.title === info.title && last.updatedAt === info.updatedAt) {
      return false;
    }
    this.sent.set(session_id, { ...info });
    return true;
  }

  forget(session_id: string): void {
    this.sent.delete(session_id);
  }

  clear(): void {
    this.sent.clear();
  }
}
