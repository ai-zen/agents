import type { SessionRow } from "./records.js";
import type { Session } from "./Session.js";

export interface ResolvedSession {
  readonly row: SessionRow;
  readonly session: Session | undefined;
}

export interface SessionReader {
  row(id: string): SessionRow | undefined;
  get(id: string): Promise<Session> | undefined;
  liveIfAssembled(id: string, live: Promise<Session>, what?: string): Promise<Session | undefined>;
}

export async function resolveSession(
  reader: SessionReader,
  sessionId: string,
): Promise<ResolvedSession | undefined> {
  const row = reader.row(sessionId);
  if (row === undefined) return undefined;
  const live = reader.get(sessionId);

  const session = live === undefined ? undefined : await reader.liveIfAssembled(sessionId, live);
  return { row, session };
}
