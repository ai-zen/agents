/**
 * `usage_update` 那一格：一轮结束时报一次上下文用量。
 *
 * 事实只有一条：那一轮最后一次请求的那台模型回过来的 `usage.prompt_tokens`（落在那条已经定稿的回话
 * 上，`AgentNS.Usage`）。ACP 的 `used` 就是那个数 —— 一次请求的 `prompt_tokens` 说的正是「这一次
 * 送进上下文多少 token」，这一层不折它：不扣缓存、不拿 `total_tokens` 顶（后者含输出，不是上下文里
 * 有多少）。
 *
 * `size` 是这一段的模型声明的 `contextWindow`（`ModelDeclaration.contextWindow`，模型那一行没写
 * 就没有）。没写就是没有这个事实，那一格不发：ACP 的省掉是「保持上次」。
 *
 * `cost` 不发：模型的价目这一侧没有，用时一个数也折不出来（不发不等于零）。
 *
 * 什么时候发：宿主在批尾那一片 `state_update`（`state: "idle"` 且带 `stopReason`，`session/updates.ts`
 * 的 `sendIdle`）—— 也就是一轮结束。订阅挂上来的那一份快照没有 `stopReason`，那一次不发。
 */
import type { ConfigModelRow } from "./configOptions.js";

/** 一片 `usage_update`：`cost` 那一格不出现（这一侧没有价目那个事实） */
export interface AcpUsageUpdate {
  readonly sessionUpdate: "usage_update";
  /** 上下文里此刻有多少 token：最后一次请求的 `prompt_tokens` */
  readonly used: number;
  /** 上下文窗口多大：模型声明的 `contextWindow`；模型没声明那一格就不带 */
  readonly size?: number;
}

/**
 * 这一帧里那条已经定稿的回话带着的 `usage.prompt_tokens`；不是一条带用量的回话就是 `undefined`。
 *
 * 只认 `agent_message` 那一条整消息：`prompt_tokens` 只在 assistant 的那一次响应上（工具结果与
 * 系统注入没有 `usage`）。`_subagent` 那几片里也有消息，那些是别的执行体的请求，不是这一段的。
 */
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

/**
 * 这一帧是不是「一轮结束」：宿主在批尾发的 `state_update`。
 *
 * 快照那一份（订阅挂上来时）与「还闲着」那一声都没有 `stopReason`，不带它的不发：那说的不是某一轮
 * 的收尾。出错与取消收场的那两片带 `stopReason: "error"` / `"cancelled"`，照样算一轮收完。
 */
export function turnEndedIn(frame: unknown): boolean {
  const update = updateIn(frame);
  if (update === undefined || update["sessionUpdate"] !== "state_update") return false;
  return update["state"] === "idle" && update["stopReason"] !== undefined;
}

/** 这一帧的 `update` 那一格（帧不是对象、或者没有那一格时交回 `undefined`） */
function updateIn(frame: unknown): Record<string, unknown> | undefined {
  if (typeof frame !== "object" || frame === null) return undefined;
  const update = (frame as { update?: unknown }).update;
  return typeof update === "object" && update !== null
    ? (update as Record<string, unknown>)
    : undefined;
}

/**
 * 这一台模型的上下文窗口：`contextWindow` 是一个正数才算数（配置那一份只收正数，这里再判一次是
 * 为防止库里的行被别处写坏了 —— 一个负数报成窗口大小，客户端会画出一条倒着的进度条）。
 * 模型认不出来、或者那一行没写这一格，就是 `undefined`（没有这个事实）。
 */
export function contextWindowOf(
  modelId: string,
  models: readonly ConfigModelRow[],
): number | undefined {
  const row = models.find((one) => one.id === modelId);
  const window = row?.contextWindow;
  return typeof window === "number" && Number.isFinite(window) && window > 0 ? window : undefined;
}

/**
 * 这一段最后一次请求的 `used` 与上一次发出去的那一份，按会话。
 *
 * 为什么要记上一次：`usage_update` 是整份替换语义，一轮结束就报一次，而两轮之间 `prompt_tokens` 与
 * 模型都没动时（比如一轮里没有请求：钩子把内循环拒了、或者那一轮只有一句被中止的话）再发一片只是
 * 同一份事实重放。逐格相同就不发。
 *
 * 一段会话收场就忘（`forget`）：那一段的流没了，这条连接上不会再收到它的片，留着的账没有用处。
 */
export class UsageStates {
  /** 按会话：`used` 是最近一次看到的那一档（还没有就是缺着），`sent` 是上一次发出去的那一份 */
  private readonly live = new Map<string, { used?: number; sent?: string }>();

  /** 这一帧里带着的那一个 `prompt_tokens`：有就记下，没有就当没有这回事 */
  note(sessionId: string, frame: unknown): void {
    const used = promptTokensIn(frame);
    if (used === undefined) return;
    const one = this.live.get(sessionId) ?? {};
    one.used = used;
    this.live.set(sessionId, one);
  }

  /**
   * 一轮结束，该发的那一片：没有 `used`（这一轮一次请求都没成过）、或者与上一次发出去的那一份逐格
   * 相同，就交回 `undefined`；否则记下这一份并交回它。
   */
  take(sessionId: string, size: number | undefined): AcpUsageUpdate | undefined {
    const one = this.live.get(sessionId);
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

  /** 这一段收场了（流没了、退了订、会话被关）：它那一笔账一起清掉 */
  forget(sessionId: string): void {
    this.live.delete(sessionId);
  }

  clear(): void {
    this.live.clear();
  }
}
