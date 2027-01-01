import { emitFact } from "../../app/events.js";
import type { SessionsDeps } from "./Sessions.js";
import type { DeletedSession } from "./Sessions.js";
import type { Session } from "./Session.js";
import type { SessionRow } from "./records.js";
import { referencedAssetsOf } from "./queries.js";

export type DeletionApp = Pick<
  SessionsDeps,
  "store" | "events" | "hasService" | "forms" | "assets" | "translator"
>;

export interface DeletionHost {
  row(id: string): Promise<SessionRow | undefined>;
  liveOf(id: string, what?: string): Promise<Session | undefined>;
  cancelHandoff(id: string): boolean;
  clearAttendance(id: string): void;
  announce(session_id: string, row: SessionRow | null): void;
}

export async function deleteSession(
  app: DeletionApp,
  host: DeletionHost,
  id: string,
): Promise<DeletedSession> {
  const rows = await app.store.sessionMessages.listBySession(id);
  const inbox = (await app.store.sessionInbox.listBySession(id)).length;

  host.cancelHandoff(id);

  // 表单与素材都是插件：`without` 掉就没有，不拦着会话删除。
  if (app.hasService("forms")) app.forms.forget(id);

  const session = await host.liveOf(
    id,
    app.translator.t(
      "its live agent cannot be killed before the rows go (the rows and both ledgers are deleted anyway)",
    ),
  );
  const referenced = referencedAssetsOf(rows, session);
  if (session !== undefined) await session.killAndWait();
  await app.store.sessionInbox.clear(id);
  await app.store.sessionMessages.deleteBySession(id);

  await app.store.sessionTools.delete(id);

  await app.store.notices.clearBySession(id);

  const sessions = (await host.row(id)) === undefined ? 0 : 1;

  await app.store.sessions.delete(id);
  host.clearAttendance(id);

  if (sessions === 1) {
    host.announce(id, null);

    emitFact(app.events, { name: "session.removed", session_id: id });
  }

  const assets = await releaseAssets(app, host, referenced);
  return {
    message_count: rows.length,
    asset_count: assets,
    inbox_count: inbox,
    session_count: sessions,
  };
}

export async function releaseAssets(
  app: DeletionApp,
  host: Pick<DeletionHost, "liveOf">,
  candidates: ReadonlySet<string>,
): Promise<number> {
  if (candidates.size === 0) return 0;
  const stillUsed = new Set<string>();
  for (const session of await app.store.sessions.list()) {
    const settled = await host.liveOf(session.id);
    const referenced = referencedAssetsOf(
      await app.store.sessionMessages.listBySession(session.id),
      settled,
    );
    for (const asset_id of referenced) stillUsed.add(asset_id);
  }
  let released = 0;
  for (const asset_id of candidates) {
    if (stillUsed.has(asset_id)) continue;
    if (app.hasService("assets")) await app.assets.forget(asset_id);
    released += 1;
  }

  return released;
}
