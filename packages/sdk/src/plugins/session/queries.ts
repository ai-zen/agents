import { assetIdsOfMessages } from "../asset/Assets.js";
import type { AgentNS } from "@ai-zen/agents-core";
import type { SessionsDeps } from "./Sessions.js";
import type { SessionRow, SessionView } from "./records.js";
import { sessionViewOf } from "./records.js";
import type { Session } from "./Session.js";
import { resolveSession } from "./resolve.js";
import { inboxEntriesOf, type WireInboxEntry } from "./updates.js";
import type { OpenedSession, SessionCost } from "./Sessions.js";
import type { MessageRow } from "../../store/Store.js";

export type QueryApp = Pick<SessionsDeps, "store" | "rows">;

export interface QueryHost {
  row(id: string): Promise<SessionRow | undefined>;
  list(workspace_id?: string): Promise<SessionRow[]>;
  get(id: string): Promise<Session> | undefined;
  liveIfAssembled(id: string, live: Promise<Session>, what?: string): Promise<Session | undefined>;
  liveOf(id: string, what?: string): Promise<Session | undefined>;
  isAttended(id: string): boolean;
  sessionMissing(id: string, message: string): Error;
}

export function referencedAssetsOf(
  rows: readonly MessageRow[],
  session: Session | undefined,
): Set<string> {
  const ids = new Set(assetIdsOfMessages(rows));
  if (session === undefined) return ids;
  for (const asset_id of assetIdsOfMessages(session.agent.messages)) ids.add(asset_id);
  return ids;
}

function wireMessageOf(row: MessageRow): AgentNS.Message {
  const { key, ...message } = row;
  return message;
}

async function messagesOf(
  app: QueryApp,
  id: string,
  session: Session | undefined,
  after?: string,
): Promise<AgentNS.Message[]> {
  if (session === undefined) {
    const options = after === undefined ? undefined : { after };
    return (await app.store.sessionMessages.listBySession(id, options)).map(wireMessageOf);
  }
  const messages = session.agent.messages;
  if (after === undefined) return [...messages];
  const at = messages.findIndex((message) => message.id === after);

  return at < 0 ? [...messages] : messages.slice(at + 1);
}

export async function viewOfSession(
  app: QueryApp,
  host: QueryHost,
  id: string,
): Promise<SessionView> {
  const resolved = await resolveSession(host, id);
  if (resolved === undefined) {
    throw host.sessionMissing(
      id,
      'Cannot identify session "{session_id}": the store holds no such record',
    );
  }
  return sessionViewOf(
    app.rows.claims("session"),
    resolved.row,
    resolved.session,
    host.isAttended(id),
  );
}

export async function openSession(
  app: QueryApp,
  host: QueryHost,
  id: string,
): Promise<OpenedSession> {
  const resolved = await resolveSession(host, id);
  if (resolved === undefined) {
    throw host.sessionMissing(
      id,
      'Cannot open session "{session_id}": the store holds no such record',
    );
  }
  return {
    session: sessionViewOf(
      app.rows.claims("session"),
      resolved.row,
      resolved.session,
      host.isAttended(id),
    ),
    messages: await messagesOf(app, id, resolved.session),
    inbox: inboxEntriesOf(await app.store.sessionInbox.listBySession(id)),
  };
}

export async function historyOfSession(
  app: QueryApp,
  host: QueryHost,
  id: string,
  after?: string,
): Promise<AgentNS.Message[]> {
  const resolved = await resolveSession(host, id);
  if (resolved === undefined) {
    throw host.sessionMissing(
      id,
      'Cannot read the history of session "{session_id}": the store holds no such record',
    );
  }
  return await messagesOf(app, id, resolved.session, after);
}

export async function listSessionViews(
  app: QueryApp,
  host: QueryHost,
  workspace_id?: string,
): Promise<SessionView[]> {
  const views: SessionView[] = [];
  for (const row of await host.list(workspace_id))
    views.push(await viewOfSession(app, host, row.id));
  return views;
}

export async function sessionCostOf(
  app: QueryApp,
  host: QueryHost,
  id: string,
): Promise<SessionCost> {
  const row = await host.row(id);
  if (row === undefined) {
    throw host.sessionMissing(
      id,
      'Cannot work out the impact of deleting session "{session_id}": the store holds no such record',
    );
  }
  const rows = await app.store.sessionMessages.listBySession(id);

  const session = await host.liveOf(id);

  const assets = referencedAssetsOf(rows, session);
  return { message_count: rows.length, asset_count: assets.size };
}

export async function inboxOfSession(
  app: QueryApp,
  host: QueryHost,
  id: string,
): Promise<WireInboxEntry[]> {
  if ((await host.row(id)) === undefined) {
    throw host.sessionMissing(
      id,
      'Cannot read the queue of session "{session_id}": the store holds no such record',
    );
  }
  return inboxEntriesOf(await app.store.sessionInbox.listBySession(id));
}
