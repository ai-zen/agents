import type { ConfigModelRow } from "./configOptions.js";

export interface AcpUsageUpdate {
  readonly sessionUpdate: "usage_update";

  readonly used: number;

  readonly size?: number;
}

export function promptTokensIn(frame: unknown): number | undefined {
  const update = updateIn(frame);
  if (update === undefined || update["sessionUpdate"] !== "agent_message") return undefined;
  const message = update["message"];
  if (typeof message !== "object" || message === null) return undefined;
  const usage = (message as { usage?: unknown }).usage;
  if (typeof usage !== "object" || usage === null) return undefined;
  const prompt = (usage as { prompt_tokens?: unknown }).prompt_tokens;
  return typeof prompt === "number" && Number.isFinite(prompt) && prompt >= 0 ? prompt : undefined;
}

export function turnEndedIn(frame: unknown): boolean {
  const update = updateIn(frame);
  if (update === undefined || update["sessionUpdate"] !== "state_update") return false;
  return update["state"] === "idle" && update["stopReason"] !== undefined;
}

function updateIn(frame: unknown): Record<string, unknown> | undefined {
  if (typeof frame !== "object" || frame === null) return undefined;
  const update = (frame as { update?: unknown }).update;
  return typeof update === "object" && update !== null
    ? (update as Record<string, unknown>)
    : undefined;
}

export function contextWindowOf(
  model_id: string,
  models: readonly ConfigModelRow[],
): number | undefined {
  const row = models.find((one) => one.id === model_id);
  const window = row?.context_window;
  return typeof window === "number" && Number.isFinite(window) && window > 0 ? window : undefined;
}

export class UsageStates {
  private readonly live = new Map<string, { used?: number; sent?: string }>();

  note(session_id: string, frame: unknown): void {
    const used = promptTokensIn(frame);
    if (used === undefined) return;
    const one = this.live.get(session_id) ?? {};
    one.used = used;
    this.live.set(session_id, one);
  }

  take(session_id: string, size: number | undefined): AcpUsageUpdate | undefined {
    const one = this.live.get(session_id);
    if (one?.used === undefined) return undefined;
    const line = `${one.used}\u0000${size === undefined ? "" : String(size)}`;
    if (one.sent === line) return undefined;
    one.sent = line;
    return {
      sessionUpdate: "usage_update",
      used: one.used,
      ...(size === undefined ? {} : { size }),
    };
  }

  forget(session_id: string): void {
    this.live.delete(session_id);
  }

  clear(): void {
    this.live.clear();
  }
}
