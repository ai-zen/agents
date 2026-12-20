import { acpFrameUpdatesOf, type AcpUpdate, type AssetBytesOf } from "./dialect.js";
import { invalidParams } from "./failures.js";

export type ReplayCursor = "start";

export function replayCursorOf(replayFrom: unknown): ReplayCursor | undefined {
  if (replayFrom === undefined || replayFrom === null) return undefined;

  const type = typeof replayFrom === "object" ? (replayFrom as { type?: unknown }).type : undefined;
  if (type === "start") return "start";
  throw invalidParams(
    `Cannot resume this session: unsupported replayFrom cursor ${JSON.stringify(replayFrom)} — ` +
      `this agent replays from {"type":"start"} only`,
  );
}

export async function replayUpdatesOf(
  messages: readonly unknown[],
  bytesOf: AssetBytesOf,
): Promise<AcpUpdate[]> {
  const updates: AcpUpdate[] = [];
  for (const message of messages) {
    if (typeof message !== "object" || message === null) continue;
    const role = (message as { role?: unknown }).role;
    const update = {
      sessionUpdate: role === "user" ? "user_message" : "agent_message",
      message,
    };
    const folded = await acpFrameUpdatesOf(update, bytesOf);

    for (const one of folded ?? []) updates.push(one);
  }
  return updates;
}

export function replayCompleteFrame(sessionId: string): {
  sessionId: string;
  update: { sessionUpdate: "replay_complete" };
} {
  return { sessionId, update: { sessionUpdate: "replay_complete" } };
}

export class HeldFrames {
  private readonly held = new Map<string, unknown[]>();

  hold(sessionId: string): void {
    if (!this.held.has(sessionId)) this.held.set(sessionId, []);
  }

  take(sessionId: string, frame: unknown): boolean {
    const held = this.held.get(sessionId);
    if (held === undefined) return false;
    held.push(frame);
    return true;
  }

  release(sessionId: string): unknown[] {
    const held = this.held.get(sessionId) ?? [];
    this.held.delete(sessionId);
    return held;
  }

  clear(): void {
    this.held.clear();
  }
}
