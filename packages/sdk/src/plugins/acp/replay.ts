import { acpFrameUpdatesOf, type AcpUpdate, type AssetBytesOf } from "./dialect.js";
import type { Log } from "../../app/ports.js";
import { passThrough, type Translator } from "../../app/translator/index.js";
import { invalidParams } from "./failures.js";
import { SessionScoped } from "./scoped.js";

export type ReplayCursor = "start";

export function replayCursorOf(
  replayFrom: unknown,
  t: Translator = passThrough,
): ReplayCursor | undefined {
  if (replayFrom === undefined || replayFrom === null) return undefined;

  const type = typeof replayFrom === "object" ? (replayFrom as { type?: unknown }).type : undefined;
  if (type === "start") return "start";
  throw invalidParams(
    t(
      'Cannot resume this session: unsupported replayFrom cursor {cursor} — this agent replays from {"type":"start"} only',
      {
        cursor: JSON.stringify(replayFrom),
      },
    ),
  );
}

export async function replayUpdatesOf(
  messages: readonly unknown[],
  bytesOf: AssetBytesOf,
  t: Translator,
  log: Log,
): Promise<AcpUpdate[]> {
  const updates: AcpUpdate[] = [];
  for (const message of messages) {
    if (typeof message !== "object" || message === null) continue;
    const role = (message as { role?: unknown }).role;
    const update = {
      sessionUpdate: role === "user" ? "user_message" : "agent_message",
      message,
    };
    const folded = await acpFrameUpdatesOf(update, bytesOf, t, log);

    for (const one of folded ?? []) updates.push(one);
  }
  return updates;
}

export function replayCompleteFrame(session_id: string): {
  sessionId: string;
  update: { sessionUpdate: "replay_complete" };
} {
  return { sessionId: session_id, update: { sessionUpdate: "replay_complete" } };
}

export class HeldFrames extends SessionScoped<unknown[]> {
  hold(session_id: string): void {
    if (this.get(session_id) === undefined) this.set(session_id, []);
  }

  take(session_id: string, frame: unknown): boolean {
    const held = this.get(session_id);
    if (held === undefined) return false;
    held.push(frame);
    return true;
  }

  release(session_id: string): unknown[] {
    const held = this.get(session_id) ?? [];
    this.forget(session_id);
    return held;
  }
}
