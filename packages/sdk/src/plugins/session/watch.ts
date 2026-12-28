import { z } from "zod";

import type { App } from "../../app/App.js";
import { sessionViewSchema, sessionViewOf, type SessionView } from "./records.js";
import { resolveSession } from "./resolve.js";

export const sessionWatchFrameSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("snapshot"), sessions: z.array(sessionViewSchema) }),

  z.object({ kind: z.literal("changed"), session: sessionViewSchema }),

  z.object({ kind: z.literal("removed"), session_id: z.string() }),
]);

export type SessionWatchFrame = z.infer<typeof sessionWatchFrameSchema>;

export type SessionWatchDeps = Pick<App, "sessions" | "rows">;

async function viewOf(app: SessionWatchDeps, session_id: string): Promise<SessionView | undefined> {
  const resolved = await resolveSession(app.sessions, session_id);
  return resolved === undefined
    ? undefined
    : sessionViewOf(
        app.rows.claims("session"),
        resolved.row,
        resolved.session,
        app.sessions.isAttended(session_id),
      );
}

type Queued = { readonly snapshot: SessionView[] } | { readonly session_id: string };

export async function* sessionWatch(app: SessionWatchDeps): AsyncIterable<SessionWatchFrame> {
  const sessions = app.sessions;
  const queue: Queued[] = [];
  let notify: (() => void) | undefined;

  let done = false;

  const wakeUp = (): void => {
    const once = notify;
    notify = undefined;
    once?.();
  };

  const pending = new Set<string>();

  let snapshotQueued = false;
  let flushQueued = false;

  const flush = (): void => {
    flushQueued = false;
    if (done || !snapshotQueued || pending.size === 0) return;
    const batch = [...pending];
    pending.clear();
    for (const session_id of batch) queue.push({ session_id });
    wakeUp();
  };

  const note = (session_id: string): void => {
    pending.add(session_id);
    if (flushQueued) return;
    flushQueued = true;
    setImmediate(flush);
  };

  const off = sessions.watchRows((change) => note(change.session_id));

  const frameOf = async (session_id: string): Promise<SessionWatchFrame> => {
    const session = await viewOf(app, session_id);
    return session === undefined ? { kind: "removed", session_id } : { kind: "changed", session };
  };

  try {
    const snapshot: SessionView[] = [];
    for (const row of sessions.list()) {
      const session = await viewOf(app, row.id);
      if (session !== undefined) snapshot.push(session);
    }
    queue.unshift({ snapshot });
    snapshotQueued = true;

    if (pending.size > 0 && !flushQueued) {
      flushQueued = true;
      setImmediate(flush);
    }

    for (;;) {
      const next = queue.shift();
      if (next !== undefined) {
        if ("snapshot" in next) yield { kind: "snapshot", sessions: next.snapshot };
        else yield await frameOf(next.session_id);
        continue;
      }
      await new Promise<void>((resolve) => {
        notify = resolve;

        if (queue.length > 0) wakeUp();
      });
    }
  } finally {
    done = true;
    off();
  }
}
