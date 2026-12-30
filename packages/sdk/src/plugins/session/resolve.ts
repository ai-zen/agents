import type { SessionRow } from "./records.js";
import type { Session } from "./Session.js";

export interface ResolvedSession {
  readonly row: SessionRow;
  readonly session: Session | undefined;
}

export interface SessionReader {
  row(id: string): Promise<SessionRow | undefined>;
  get(id: string): Promise<Session> | undefined;
  liveIfAssembled(id: string, live: Promise<Session>, what?: string): Promise<Session | undefined>;
}

export async function resolveSession(
  reader: SessionReader,
  session_id: string,
): Promise<ResolvedSession | undefined> {
  const row = await reader.row(session_id);
  if (row === undefined) return undefined;
  const live = reader.get(session_id);

  const session = live === undefined ? undefined : await reader.liveIfAssembled(session_id, live);
  return { row, session };
}
