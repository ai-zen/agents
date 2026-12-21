import { stderrLog } from "../../app/ports.js";
import { passThrough, type Translator } from "../../modules/translator/index.js";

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

export function acpStandardUpdatesOf(
  update: unknown,
  t: Translator = passThrough,
): AcpUpdate[] | undefined {
  if (typeof update !== "object" || update === null) return undefined;
  const record = update as Record<string, unknown>;
  const kind = record["sessionUpdate"];
  if (kind === "_notice") return noticeUpdatesOf(record, t);
  if (kind === "_session") return sessionUpdatesOf(record);
  return undefined;
}

function noticeUpdatesOf(record: Record<string, unknown>, t: Translator): AcpUpdate[] | undefined {
  const row = record["notice"];
  if (typeof row !== "object" || row === null) return undefined;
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
    return undefined;
  }
  if (message === "") {
    writeStderr(t("acp：没有正文的通知（code {code}）无法作为 ACP 通知发出", { code }));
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
  return level === "success" ? "_success" : undefined;
}

function sessionUpdatesOf(record: Record<string, unknown>): AcpUpdate[] | undefined {
  const raw = record as unknown as AcpUpdate;
  const session = record["session"];

  if (session === null) return [raw];
  if (typeof session !== "object" || session === undefined) return undefined;
  const row = session as Record<string, unknown>;
  const info = sessionInfoOf(row);
  if (info.title === undefined && info.updatedAt === undefined) return [raw];
  return [raw, { sessionUpdate: "session_info_update", ...info }];
}

function sessionInfoOf(row: Record<string, unknown>): SessionInfo {
  const name = row["name"];
  const updatedAt = row["updatedAt"];
  return {
    ...(typeof name === "string" && name !== "" ? { title: name } : {}),

    ...(typeof updatedAt === "number" ? { updatedAt: new Date(updatedAt).toISOString() } : {}),
  };
}

export class SessionInfos {
  private readonly sent = new Map<string, SessionInfo>();

  advance(sessionId: string, info: SessionInfo): boolean {
    const last = this.sent.get(sessionId);
    if (last !== undefined && last.title === info.title && last.updatedAt === info.updatedAt) {
      return false;
    }
    this.sent.set(sessionId, { ...info });
    return true;
  }

  forget(sessionId: string): void {
    this.sent.delete(sessionId);
  }

  clear(): void {
    this.sent.clear();
  }
}

function writeStderr(line: string): void {
  stderrLog.warn(line);
}
