/**
 * D7 那两片标准变体：`_notice` 折成 ACP 的 `notice`，`_session` 那一行再折出一片 `session_info_update`。
 *
 * 为什么要折：`_notice` / `_session` 是带下划线前缀的私扩展，规矩的客户端按协议条款一律当没看见
 * （`Values beginning with _ are reserved for implementation-specific extensions`）—— 于是「给用户
 * 的一句话」与「这一段叫什么、什么时候动过」这两件事，在 ACP 客户端上等于不存在。ACP 恰好有对应的
 * 两个标准变体。
 *
 * `_notice` 折过去之后**不再发那一份 `_notice`**：同时认得两边的客户端会把同一句话显示两遍，而这一条
 * 连接上没有谁读 `_notice`（那是我们自己的客户端在 CLI 那条路上读的，不在 ACP 这条路上）。
 * `_session` 不一样：它带着整行，是另一件事，照旧整份发（协议给实现自留的那一格用得正当），
 * `session_info_update` 是**加**的，不是换的 —— 一片是扩展位、一片是元数据，对端不会把同一件事显示
 * 两遍。
 *
 * 这里会出什么错：语气那一格折错一档，一句话的轻重就没了（`success` 折成 `info` 就是把「成了」说成
 * 「知道了」）；把空 `message` 拿一个替它编的 `title` 顶上，就是把「没有话要说」说成一句话。
 */
import { stderrLog } from "../app/ports.js";

import type { AcpUpdate } from "./dialect.js";

/** 一片折好的 `notice`：`severity` 是 ACP 那三档，或者它给实现自留的 `_success` */
export interface AcpNoticeUpdate {
  readonly sessionUpdate: "notice";
  readonly severity: string;
  /** 必填非空：我们那一句话就是它 */
  readonly title: string;
  /** `code` 给读的人对着宿主那一行查；`noticeId` 是那一行自己的 id（`notice.list` / `notice.delete` 认它） */
  readonly _meta: { readonly code: string; readonly noticeId: string };
}

/** 一片 `session_info_update`：两格都可省，省掉的那一格在对端保持原值 */
export interface AcpSessionInfoUpdate {
  readonly sessionUpdate: "session_info_update";
  readonly title?: string;
  readonly updatedAt?: string;
}

/**
 * 这一段这一份元数据（`title` 是那一行的 `name`，`updatedAt` 是那一行的毫秒换成 RFC 3339）。
 * 名字是空串时不带 `title`：那一行此刻没有名字，而 `title: ""` 会把对端的标题设成空串。
 */
export interface SessionInfo {
  readonly title?: string;
  readonly updatedAt?: string;
}

/**
 * 这一帧是不是那两片之一，折出来是几片：
 * - `undefined` —— 不是这两片，或者那一片的形状读不出来（坏帧原样转出去，让读的人看见坏在哪一格）；
 * - `[]` —— 折过了，而这一片不发（只有一种：`notice` 的 `message` 是空串，已经记了一行 stderr）；
 * - 其余就是那几片。
 *
 * `_session` 那一片交回的是**两片**（`_session` 自己在前，`session_info_update` 在后）：整行是事实，
 * 那份元数据是它身上 `name` / `updatedAt` 两格的投影 —— 与工具调用那一条同一个道理（源在前、
 * 投影在后）。
 */
export function acpStandardUpdatesOf(update: unknown): AcpUpdate[] | undefined {
  if (typeof update !== "object" || update === null) return undefined;
  const record = update as Record<string, unknown>;
  const kind = record["sessionUpdate"];
  if (kind === "_notice") return noticeUpdatesOf(record);
  if (kind === "_session") return sessionUpdatesOf(record);
  return undefined;
}

/** `_notice` 那一片：那一行在 `notice` 格上（`noticeRowSchema`） */
function noticeUpdatesOf(record: Record<string, unknown>): AcpUpdate[] | undefined {
  const row = record["notice"];
  if (typeof row !== "object" || row === null) return undefined;
  const notice = row as Record<string, unknown>;
  const severity = severityOf(notice["level"]);
  const message = notice["message"];
  const code = notice["code"];
  const noticeId = notice["id"];
  // 这几格读不出来就是一片认不出的 `_notice`：原样转出去，不编一份话出来
  if (
    severity === undefined ||
    typeof message !== "string" ||
    typeof code !== "string" ||
    typeof noticeId !== "string"
  ) {
    return undefined;
  }
  if (message === "") {
    // ACP 的 `Notice.title` 是必填非空的一格：编一个替它顶上，就是把「没有话要说」说成一句话
    writeStderr(`acp: a notice with no message cannot go out as an ACP notice (code "${code}")`);
    return [];
  }
  return [
    {
      sessionUpdate: "notice",
      severity,
      title: message,
      _meta: { code, noticeId },
    },
  ];
}

/**
 * 语气那一格：`info` / `warning` / `error` 照抄；`success` 走 `_success` —— ACP 的三档里没有它，
 * 而把它折成 `info` 就是把「成了」说成「知道了」。读不出来的语气交回 `undefined`。
 */
function severityOf(level: unknown): string | undefined {
  if (level === "info" || level === "warning" || level === "error") return level;
  return level === "success" ? "_success" : undefined;
}

/** `_session` 那一片：整行在 `session` 格上（`sessionViewSchema`），`null` 是那一行已经没了 */
function sessionUpdatesOf(record: Record<string, unknown>): AcpUpdate[] | undefined {
  const raw = record as unknown as AcpUpdate;
  const session = record["session"];
  // 行没了：没有哪一份元数据可以带走，说「没了」的是那一片 `_session` 自己
  if (session === null) return [raw];
  if (typeof session !== "object" || session === undefined) return undefined;
  const row = session as Record<string, unknown>;
  const info = sessionInfoOf(row);
  if (info.title === undefined && info.updatedAt === undefined) return [raw];
  return [raw, { sessionUpdate: "session_info_update", ...info }];
}

/** 那一行上的两格折成一份元数据：名字是空串就不带 `title`，时间读不出来就不带 `updatedAt` */
function sessionInfoOf(row: Record<string, unknown>): SessionInfo {
  const name = row["name"];
  const updatedAt = row["updatedAt"];
  return {
    ...(typeof name === "string" && name !== "" ? { title: name } : {}),
    // 行上的 `updatedAt` 是 epoch 毫秒，这一格要的是 RFC 3339
    ...(typeof updatedAt === "number" ? { updatedAt: new Date(updatedAt).toISOString() } : {}),
  };
}

/**
 * 这一段上一次发出去的那一份元数据，按会话。
 *
 * 为什么要记：`_session` 是「整行变了就发」—— 排队条数一动就一片，每片都跟着重发同一份
 * `session_info_update` 只是噪声（对端那边标题与时间一个字都没变）。只在真的变了时发。
 *
 * 一段会话收场就忘（`forget`）：那一段的流没了，这条连接上不会再收到它的片，留着的账没有用处。
 */
export class SessionInfos {
  private readonly sent = new Map<string, SessionInfo>();

  /** 这一份要不要发：与上一次发出去那一份逐格相同就不发，交回 `false` */
  advance(sessionId: string, info: SessionInfo): boolean {
    const last = this.sent.get(sessionId);
    if (last !== undefined && last.title === info.title && last.updatedAt === info.updatedAt) {
      return false;
    }
    this.sent.set(sessionId, { ...info });
    return true;
  }

  /** 这一段收场了（流没了、退了订、会话被关）：它那一笔账一起清掉 */
  forget(sessionId: string): void {
    this.sent.delete(sessionId);
  }

  /** 这一条连接关了（对端走了、stdin 结束了）：所有会话一起清掉 */
  clear(): void {
    this.sent.clear();
  }
}

/** 理由同上（`acp.ts` 的 `writeStderr`）：ACP 这一侧不持根，去处就是 sdk 那一份默认实现 */
function writeStderr(line: string): void {
  stderrLog.warn(line);
}
