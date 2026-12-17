/**
 * `session/resume` 的 `replayFrom`：把宿主保留的那段历史重放成 ACP 的方言。
 *
 * 为什么要重放：对端关掉编辑器再打开、点进那段会话时，手上是空的 —— 事实全在宿主那一侧
 * （`session.history` 那一条）。不给重放的话，界面上那一段就是一片空白，而库里的每一句都还在。
 *
 * 折算**不另写一套**：一条历史消息先摆成实时流上那一条更新的形状（`user` → `user_message`，
 * 其余 → `agent_message`），再交给 `dialect.ts` 的 `acpFrameUpdatesOf` 折 —— 与实时流同一个函数，
 * 于是图片块、工具调用那几片（消息在前、调用在后）、正文块的空与不空，处处都只有一份判据。
 * 这里会出什么错：两处各写一份折法，历史与实时就会在某一类块上分家（同一条消息，重开一次长得
 * 与刚才不一样）。
 */
import { acpFrameUpdatesOf, type AcpUpdate, type AssetBytesOf } from "./dialect.js";
import { invalidParams } from "./failures.js";

/**
 * 认得的游标：`{ type: "start" }`，含头，从保留的历史第一格起。
 * 今天只认它一个 —— 别的游标（`_` 前缀那种自定义的）没有「从哪儿起」的语义可给。
 */
export type ReplayCursor = "start";

/**
 * 请求里那一格 `replayFrom` 折成什么：
 * - 不给 / `null` → `undefined`（不重放，也就不发 `replay_complete`）；
 * - `{ type: "start" }` → `"start"`（重放全段）；
 * - 其余 → 拒 `-32602`。协议原话：不认得的游标 MUST 拒，**不许换一个游标顶上、也不许不重放就接上**
 *   —— 那样的话对端以为历史到齐了，界面上一片空白，而这一侧一句失败都没给。
 */
export function replayCursorOf(replayFrom: unknown): ReplayCursor | undefined {
  if (replayFrom === undefined || replayFrom === null) return undefined;
  // 游标是一个对象（`{ type }`）：裸的字符串「start」不是那个形状，也不认
  const type = typeof replayFrom === "object" ? (replayFrom as { type?: unknown }).type : undefined;
  if (type === "start") return "start";
  throw invalidParams(
    `Cannot resume this session: unsupported replayFrom cursor ${JSON.stringify(replayFrom)} — ` +
      `this agent replays from {"type":"start"} only`,
  );
}

/**
 * 历史那几条消息折成 ACP 的几片，次序就是历史那个次序（一条一条顺着来，每条里面还是「消息那一片
 * 在前、工具调用那几片在后」）。
 *
 * 形状不对的那一条（不是对象）跳过：历史是从库里读出来的一行行 JSON，这一层不该为一格读不出来的
 * 东西把整条 `session/resume` 弄挂 —— 也正因为跳过了它，那一条不会出现在重放里。
 */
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
    // 这一条已经是「消息」那个形状了，折法不会交回 `undefined`；真交回来就是那一条认不出来，跳过它
    for (const one of folded ?? []) updates.push(one);
  }
  return updates;
}

/**
 * 重放收尾的那一片：协议要求带 `replayFrom` 的 `session/resume` **恰好一片**，排在最后一个重放片
 * 之后、答复之前，空重放也要发；而重放没能跑完时不许发它。
 */
export function replayCompleteFrame(sessionId: string): {
  sessionId: string;
  update: { sessionUpdate: "replay_complete" };
} {
  return { sessionId, update: { sessionUpdate: "replay_complete" } };
}

/**
 * 重放期间扣住的实时片，按会话。
 *
 * 协议原话：收到带 `replayFrom` 的请求之后、`replay_complete` 之前，Agent 必须把这一段的实时片
 * 扣住 —— 不扣的话，重放的那几片与实时那几片在线上搅在一起，对端分不出哪一片是历史、哪一片是
 * 此刻。扣住不等于丢掉：{@link release} 把它们原样交回去。
 */
export class HeldFrames {
  private readonly held = new Map<string, unknown[]>();

  /** 这一段开始扣：扣的这一刻起进来的实时片都收在这里 */
  hold(sessionId: string): void {
    if (!this.held.has(sessionId)) this.held.set(sessionId, []);
  }

  /** 这一片要不要扣住：这一段在扣着就收下并交回 `true`，别的会话照旧 */
  take(sessionId: string, frame: unknown): boolean {
    const held = this.held.get(sessionId);
    if (held === undefined) return false;
    held.push(frame);
    return true;
  }

  /** 这一段不再扣，扣住的那几片按原来的次序交回去（没有在扣就是空数组） */
  release(sessionId: string): unknown[] {
    const held = this.held.get(sessionId) ?? [];
    this.held.delete(sessionId);
    return held;
  }

  /** 这一条连接关了：扣着的片跟着一起没了（连接不在了，它们也没有去处） */
  clear(): void {
    this.held.clear();
  }
}
