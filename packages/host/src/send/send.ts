/**
 * `agents-host send` 的后一半：从数据根上那一台宿主，把一句话投给一段具名会话。
 *
 * 这一层不是一条新协议：它只调过程表上已经有的那两条 —— `session.list`（认名字，也认这一行在不在）与
 * `session.push`（投递那一格）。取走时机仍由宿主的队列与两道闸决定，投递不创建、也不复活会话。
 *
 * 三种投不进去的情形各回一句成品话，判据都在宿主那一侧的数据上：会话不在是 `session.list` 那一行里
 * 没有它；会话在而没有活 agent 是行在、`alive` 是 false（没叫醒与装配不上在视图上是同一格）；输入闸
 * 关着是投的时候宿主拒收（`input-paused`）。前两种在线上折成同一个答复（`session.push` 的 `not-found`
 * / `session-missing`），所以「这一行在不在」只有 `session.list` 答得出来 —— 这一层先列再投，认名字与
 * 判那一格走同一次读。
 *
 * 宿主不在就报错，不拉起一台，也不投成一份假的回执：`acp` 那一路会拉起（编辑器那一侧没有别的路），
 * 而这条命令说的是「往那一段里说句话」—— 这台机器上没有宿主在服务，本身就是答案。
 *
 * 这里会出什么错：拿 `wake` 顶替判活物（投递于是成了复活会话的那条路，用户关掉的会话被连人带队列
 * 拉回来）；或者把 `input-paused` 与「没有活 agent」折成同一句（前者等闸开了就能投，后者要先去叫醒）。
 */
import type { SessionView } from "@ai-zen/agents-sdk";
import { pathsFor } from "@ai-zen/agents-sdk/host";
import {
  ClientError,
  connectHostApi,
  isProcessAlive,
  localToken,
  readHostFile,
} from "@ai-zen/agents-sdk/server-client";
import type { ConnectedHostApi } from "@ai-zen/agents-sdk/server-client";

/** `agents-host send` 要的那几格 */
export interface SendOptions {
  /** 数据根：发现文件（`v2/run/host.json`）与令牌（`v2/run/token`）都从它下面读 */
  readonly dataRoot: string;
  /** 会话的 id 或名字；线上只认 id，名字由 `session.list` 那一份行认出来 */
  readonly session: string;
  /** 投进去的那一句话 */
  readonly content: string;
  /** 急缓两档，与线上 `priority` 同两档；不给就是急档 */
  readonly priority?: "high" | "low";
  /** 同一条消息重投时带的键；长度那一判据归宿主（`session.push` 那一处），这里原样交上去 */
  readonly idempotencyKey?: string;
  /**
   * 来源标签（定时任务就是 `cron`）：给了就是「别人寄来的」，对方历史里会多一行「这条消息来自 <label>
   * 自动推送」；不给就是用户自己说的。空串那一判据归宿主，这里原样交上去
   */
  readonly source?: string;
}

/**
 * 投进去了，或者投不进去的那一句（英文成品句，直接写 stderr）。
 *
 * `sessionId` 是认出来的那一段：给的是名字时它与入参不同，回执因此按它说。
 */
export type SendOutcome =
  | { readonly ok: true; readonly sessionId: string; readonly messageId: string }
  | { readonly ok: false; readonly sentence: string };

export async function sendToSession(options: SendOptions): Promise<SendOutcome> {
  const paths = pathsFor(options.dataRoot);

  let found: ReturnType<typeof readHostFile>;
  try {
    found = readHostFile(paths.hostFile);
  } catch (cause) {
    return refused(`Cannot read the discovery file ${paths.hostFile}: ${describe(cause)}`);
  }
  if (found === undefined) {
    return refused(`Cannot reach a host: no discovery file at ${paths.hostFile}`);
  }
  // 探活读的是发现文件上那个 pid：文件可能是上一台留下的，它没走到清文件那一步就没了
  if (!isProcessAlive(found.pid)) {
    return refused(
      `Cannot reach the host at ${found.url}: process ${String(found.pid)} is not running (${paths.hostFile})`,
    );
  }
  const token = localToken(paths.tokenFile);
  if (token === "") {
    return refused(`Cannot present a host token: "${paths.tokenFile}" holds none`);
  }

  let connected: ConnectedHostApi;
  try {
    connected = await connectHostApi(found.url, { token });
  } catch (cause) {
    return refused(`Cannot connect to the host at ${found.url}: ${describe(cause)}`);
  }
  try {
    let sessions: readonly SessionView[];
    try {
      ({ sessions } = await connected.api["session.list"].query({}));
    } catch (cause) {
      return refused(`Cannot read the sessions of the host at ${found.url}: ${describe(cause)}`);
    }

    const pick = pickSession(sessions, options.session);
    if (pick === undefined) {
      return refused(
        `Cannot find the session "${options.session}": the host at ${found.url} has no session with that id or name`,
      );
    }
    if (pick.kind === "shared") {
      return refused(
        `Cannot tell which session "${options.session}" is meant: ${String(pick.sessionIds.length)} sessions share that name (${pick.sessionIds.join(", ")})`,
      );
    }
    if (!pick.view.alive) {
      return refused(
        `Cannot deliver to session "${pick.view.sessionId}": no agent is running it, wake it first`,
      );
    }

    try {
      const receipt = await connected.api["session.push"].mutate({
        sessionId: pick.view.sessionId,
        content: options.content,
        ...(options.priority === undefined ? {} : { priority: options.priority }),
        ...(options.idempotencyKey === undefined ? {} : { idempotencyKey: options.idempotencyKey }),
        ...(options.source === undefined ? {} : { source: options.source }),
      });
      return { ok: true, sessionId: receipt.sessionId, messageId: receipt.messageId };
    } catch (cause) {
      return refused(pushSentenceOf(cause, pick.view.sessionId));
    }
  } finally {
    await connected.close();
  }
}

/** 认一段的结果：认出来的那一段，或者同名的多于一段（那几个 id 由调用方点名） */
type Pick =
  | { readonly kind: "found"; readonly view: SessionView }
  | { readonly kind: "shared"; readonly sessionIds: readonly string[] };

/**
 * 在一张会话表里认一段：先认 id（它唯一），再认名字。
 *
 * 先认 id 是有意的：一个字符串既是某一段的 id、又是另一段的名字时，敲 id 的人指的是那一段。
 * 同名的多于一段时交出全部那几段，由调用方报错 —— 挑一个等于替人猜，而脚本里的 `--session build`
 * 猜错了就是把话投给了另一段会话。
 */
function pickSession(rows: readonly SessionView[], asked: string): Pick | undefined {
  const byId = rows.find((row) => row.sessionId === asked);
  if (byId !== undefined) return { kind: "found", view: byId };
  const named = rows.filter((row) => row.name === asked);
  if (named.length === 1) return { kind: "found", view: named[0] };
  if (named.length > 1) return { kind: "shared", sessionIds: named.map((row) => row.sessionId) };
  return undefined;
}

/**
 * 投递被拒的那一句。
 *
 * 输入闸这一档**不**在这一层先判：闸是宿主的，投的那一刻由它判（`Session.push` 抛 `input-paused`）。
 * 在这里先问一次，就会把一个马上要打开的闸说成关着，而真正的拒收点仍然在那一处。
 * 剩下的（幂等键收的是另一句话、正文不成立、宿主自己出了事）宿主那一句已经是成品，原样交回去：
 * 这一侧重拼一句就是同一件事的第二句话。
 */
function pushSentenceOf(cause: unknown, sessionId: string): string {
  if (cause instanceof ClientError) {
    if (cause.code === "input-paused") {
      return `Cannot deliver to session "${sessionId}": the input gate is closed, it does not take new messages`;
    }
    // 列表说这一段在跑，投的那一刻它已经拆了：与「没有活 agent」同一件事，下一步都是先叫醒
    if (cause.code === "session-missing") {
      return `Cannot deliver to session "${sessionId}": no agent is running it, wake it first`;
    }
    return cause.message;
  }
  return describe(cause);
}

function refused(sentence: string): SendOutcome {
  return { ok: false, sentence };
}

function describe(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
