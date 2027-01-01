import type { SessionRow } from "./records.js";
import type { Session } from "./Session.js";
import type { Sessions } from "./Sessions.js";

export interface ResolvedSession {
  readonly row: SessionRow;
  readonly session: Session | undefined;
}

export async function resolveSession(
  reader: Pick<Sessions, "row" | "get" | "liveIfAssembled">,
  session_id: string,
): Promise<ResolvedSession | undefined> {
  const row = await reader.row(session_id);
  if (row === undefined) return undefined;
  const live = reader.get(session_id);

  const session = live === undefined ? undefined : await reader.liveIfAssembled(session_id, live);
  return { row, session };
}
