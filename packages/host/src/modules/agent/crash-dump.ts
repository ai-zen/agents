import { mkdir, readdir, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { Agent, AgentNS, ChatParams, ChatRequest } from "@ai-zen/agents-core";
import { SILENT_LOG, type LogSink } from "@ai-zen/agents-sdk";

/**
 * 会话出错时的现场转储：把「真正发出去的那次请求」与「失败那一刻的消息」写成一份 JSON。
 *
 * 为什么需要它：出错之后能查的就三样 —— 内核那条 `failed` 事实、宿主日志里的一行、界面上的一句
 * 提示。而事后真正要回答的问题是「模型到底收到了什么」，那三样一条都答不上来：库里那份是按事实
 * 异步落库的，出错时最后几条可能还没写进去；而模型看到的是组装之后的那一份（`omit` / `hidden`
 * 筛过、附件换成了内容段）。于是留一份发出去的原样，是唯一能复盘的东西。
 *
 * 与「工具输出超限落盘」（`outputGuard`）是同一类做法：现场比一句话值钱，落盘让它可以被反复看。
 *
 * ## 四件刻意的事
 *
 * - **异步写**：这条路在 `failed` 的派发栈里，那是内核在等的一次同步派发。用同步 IO 就等于让一次
 *   几 MB 的写把整段会话（以及同一进程里别的会话）按在那里等。
 * - **转储失败不许把会话带崩**：这一拍已经在出错，抛出去就是把它再拽一次。所以一律接住、只走
 *   `onError`。也不许静默：写不出去要有一句。
 * - **不脱敏**：这份内容与库里那份是同一批消息（宿主的库本来就有它们），落到同一个数据根下的
 *   `logs/` 里没有多暴露任何东西；反过来，把正文改成 `***` 就等于把要排查的东西删掉了。
 * - **只留最近几份**：一段会话出一次错写一份，坏的模型端点会让你连错十几次。份数与总字节双封顶，
 *   超了从最老的开始删。
 */

/** 一次请求的现场：`request-ready` 那一刻交给它的东西（消息是同一批对象，不另拷一份） */
export interface CrashDumpRequest {
  /** 这一刻（毫秒）：「这条请求是几点发出去的」 */
  readonly at: number;
  readonly params: ChatParams;
  /** 工具清单：只记名字。完整 schema 每次请求都一样，重复写进每一份只会让它更难读 */
  readonly tools: readonly string[];
  readonly messages: readonly AgentNS.Message[];
}

/** 转储的落点与保留策略 */
export interface CrashDumpOptions {
  /** 落盘目录（`<数据根>/logs/crash`） */
  readonly dir: string;
  /**
   * 写失败时的出口。与观察者同一个 `onError`：这条路只能在出错的时候被走到，
   * 而它自己出的错不该有另一个场所
   */
  readonly onError: (error: unknown, what: string) => void;
  /**
   * 写一句人话的地方：转储落到哪个文件了。
   *
   * 这一句给的是排查的人（日志里有时间、有会话 id，能对上别的事实）；说给用户听的那一句在
   * `CrashNotice`，它拿的是这里写成功之后的路径 —— 两条渠道各自成立，日志这一条不因为界面上
   * 有了就省掉。
   * 不注入就什么都不写（{@link SILENT_LOG}）：与仓里别的可选日志口一样，缺省值只在一处定。
   */
  readonly log?: LogSink;
  /**
   * 一份写下去之后说一句「它在哪」。
   *
   * 入口是 `CrashNotice`（会话内通知）；这里只留一个口子 —— 写成功的路径只有这个模块拿得到，
   * 而「怎么告诉用户」不属于落盘。不注入就只是不说，落盘照旧。
   */
  readonly announce?: (input: CrashDumpInput, file: string) => void;
  /** 留几份（缺省 {@link KEEP_FILES}） */
  readonly keepFiles?: number;
  /** 全部加起来不超过多少字节（缺省 {@link KEEP_BYTES}） */
  readonly keepBytes?: number;
}

/** 留最近 10 份 */
export const KEEP_FILES = 10;
/** 10 份加起来不超过 50 MB：一段长会话的一次请求就可能几 MB */
export const KEEP_BYTES = 50 * 1024 * 1024;

/** 一次转储要写下去的全部事实 */
export interface CrashDumpInput {
  readonly sessionId: string;
  /** 出错的那个 Agent（身份、模型、参数、消息都从它现读） */
  readonly agent: Agent;
  readonly error: unknown;
  /** 出错的那条消息（`failed` 事实里带的那一条；没有就是 `undefined`） */
  readonly message?: AgentNS.Message;
  /** 宿主版本：让这一份能对上那一版的代码 */
  readonly hostVersion: string;
  /** 此刻的时间（毫秒）：由调用方给，方便用例写死 */
  readonly now: number;
}

/**
 * 现场转储。一个进程一份：它只记「每一段会话最近一次请求」，写的时候现读那一份。
 *
 * 为什么记的是最近一次、而不是每一次：出错的永远是最近那一次（一段会话同一个时刻只有一条请求在
 * 路上）。记多份只是给内存加负担，而排查照样只看失败前那一次 —— 它就在这个 Map 里，跟着下一次
 * 请求被覆盖。
 */
export class CrashDump {
  private readonly requests = new Map<string, CrashDumpRequest>();
  private readonly keepFiles: number;
  private readonly keepBytes: number;
  private readonly log: LogSink;

  constructor(private readonly options: CrashDumpOptions) {
    this.keepFiles = options.keepFiles ?? KEEP_FILES;
    this.keepBytes = options.keepBytes ?? KEEP_BYTES;
    this.log = options.log ?? SILENT_LOG;
  }

  /**
   * 记下这一段这一次要发出去的请求（`request-ready` 那一拍）。
   *
   * 存的是同一批消息对象，不拷贝：那一份在请求发出去之后就不再变化（每次请求都重新组装），
   * 而拷贝一份整段历史比这段会话本身还占地方。
   */
  remember(sessionId: string, request: ChatRequest & { messages: AgentNS.Message[] }): void {
    this.requests.set(sessionId, {
      at: Date.now(),
      params: request.params,
      tools: (request.tools ?? []).map((tool) => tool.function.name),
      messages: request.messages,
    });
  }

  /**
   * 出错：写一份现场，交回它的路径（写不成返回 `null`）。
   *
   * 不抛：调用方在 `failed` 的派发栈里，那一拍已经在出错，第二个异常只会把会话再拽一次。
   */
  async write(input: CrashDumpInput): Promise<string | null> {
    try {
      // 序列化在这里做（同步、纯内存）：它必须在 `await` 之前完成 —— 那一刻的 `agent.messages`
      // 还会被写下去，落到磁盘上的每一片都可能出自不同的时刻，复盘时看不出这是一份快照
      const body = `${JSON.stringify(this.payloadOf(input), replacer, 2)}\n`;
      await mkdir(this.options.dir, { recursive: true });
      const file = join(this.options.dir, `${sessionIdForFile(input.sessionId)}-${input.now}.json`);
      await writeFile(file, body, "utf8");
      this.log.warn(`[crash-dump] ${input.sessionId}: ${file}`);
      // 先于 `prune`：说出去的那一刻这个文件一定还在（保留策略可能删掉它，那时是下一次的替换）
      this.options.announce?.(input, file);
      await this.prune();
      return file;
    } catch (error) {
      this.options.onError(error, "crash-dump");
      return null;
    }
  }

  /** 这一刻手上记着的请求（用例与诊断用；不参与任何判断） */
  requestOf(sessionId: string): CrashDumpRequest | undefined {
    return this.requests.get(sessionId);
  }

  /**
   * 一份现场的全部内容。
   *
   * 分四块，每一块答一个问题：这一份是谁的（`session`）、出错那一刻是什么（`failure`）、
   * 模型收到的是什么（`request`）、这一段现在有什么（`live`）。
   *
   * `live` 与 `request.messages` 有重叠，这是刻意的：前者含失败那条消息（它从没发出去过），
   * 后者含组装时被筛掉的那些（`omit` / `hidden`）。少任何一边，复盘都要靠猜。
   */
  private payloadOf(input: CrashDumpInput): unknown {
    const agent = input.agent;
    const request = this.requests.get(input.sessionId);
    return {
      capturedAt: new Date(input.now).toISOString(),
      hostVersion: input.hostVersion,
      session: {
        sessionId: input.sessionId,
        agentId: agent.id,
        definitionId: definitionIdOf(agent),
        model: { id: agent.model.id, declaration: agent.model.declaration },
        params: agent.params,
      },
      failure: {
        error: errorShape(input.error),
        messageId: input.message?.id ?? null,
        message: input.message ?? null,
        toolCall: toolCallOf(agent.messages, input.message),
      },
      request:
        request === undefined
          ? null
          : {
              capturedAt: new Date(request.at).toISOString(),
              params: request.params,
              tools: request.tools,
              messages: request.messages,
            },
      live: { messages: agent.messages },
    };
  }

  /**
   * 只留最近几份：按修改时间从新到旧排，超份的删掉，再从最老的开始删到总字节封顶。
   *
   * 按修改时间而不是整条文件名：文件名前半段是会话 id，字典序与时间无关。同一毫秒内的几份在修改
   * 时间上并列，这时才用文件名末尾那一格时刻断开（见 {@link newestFirst}）。
   * 一个文件都删不掉（被占用、目录里混了别的东西）不算转储失败 —— 这一份已经写出去了。
   */
  private async prune(): Promise<void> {
    try {
      const names = (await readdir(this.options.dir)).filter((name) => name.endsWith(".json"));
      const files = (
        await Promise.all(
          names.map(async (name) => {
            const path = join(this.options.dir, name);
            try {
              const info = await stat(path);
              return { path, at: info.mtimeMs, stamp: capturedAtOf(name), bytes: info.size };
            } catch {
              return null;
            }
          }),
        )
      )
        .filter((item): item is PruneFile => item !== null)
        .sort(newestFirst);

      const keep = new Set<string>();
      let bytes = 0;
      for (const [index, file] of files.entries()) {
        // 第一份就是刚写的这一份，一定留：它哪怕自己超过总字节上限，也是这次要看的那一份
        const mustKeep = index === 0;
        if (!mustKeep && index >= this.keepFiles) continue;
        if (!mustKeep && bytes + file.bytes > this.keepBytes) continue;
        bytes += file.bytes;
        keep.add(file.path);
      }

      await Promise.all(
        files.filter((file) => !keep.has(file.path)).map((file) => rm(file.path, { force: true })),
      );
    } catch (error) {
      this.options.onError(error, "crash-dump-prune");
    }
  }
}

/** `prune` 排序用的一份：路径、修改时间、文件名里的时刻、字节数 */
interface PruneFile {
  readonly path: string;
  readonly at: number;
  /** 文件名末尾那一格（毫秒）；不是这个模块写下的名字时为 `null` */
  readonly stamp: number | null;
  readonly bytes: number;
}

/**
 * 新到旧：先看修改时间，并列时看文件名里的那一格时刻。
 *
 * 并列是真实存在的：修改时间由内核按节拍取，同一毫秒内写的几份得到完全相同的值（实测连写三份
 * 有两份并列）。`sort` 在并列时保留 `readdir` 的顺序，而那是文件在目录里的存放顺序，与写入先后
 * 无关 —— 于是「最新的」变成随机的，`mustKeep` 保住的就可能不是刚写的那一份。文件名末尾是写下
 * 这一份的时刻，那里没有这个问题。
 *
 * 两格都并列（同一个毫秒里同一段会话出错两次，或者名字不是这个模块写的）时按路径倒序：它不
 * 承诺先后，只保证这一步的结果与目录顺序无关。
 */
function newestFirst(left: PruneFile, right: PruneFile): number {
  if (right.at !== left.at) return right.at - left.at;
  if (left.stamp !== null && right.stamp !== null && left.stamp !== right.stamp) {
    return right.stamp - left.stamp;
  }
  if (left.path === right.path) return 0;
  return left.path < right.path ? 1 : -1;
}

/** 文件名末尾的那一格：`<会话>-<毫秒>.json` 的后半段 */
function capturedAtOf(name: string): number | null {
  const matched = /-(\d+)\.json$/.exec(name);
  return matched === null ? null : Number(matched[1]);
}

/**
 * 文件名里的那一段：会话 id 原样用，只把路径分隔符与非可见字符换掉。
 *
 * 它要能一眼认出是哪一段会话，所以不做哈希；而它是用户数据的一部分，不能让它把文件名带出目录。
 */
function sessionIdForFile(sessionId: string): string {
  return sessionId.replace(/[^A-Za-z0-9._-]/g, "_");
}

/** error 的 `cause` 可能是一整棵任意形状的对象：只在它是 Error 时再降一层 */
function errorShape(error: unknown): Record<string, unknown> {
  if (!(error instanceof Error)) return { value: error };
  const shape: Record<string, unknown> = {
    name: error.name,
    message: error.message,
    stack: error.stack ?? null,
  };
  const code = (error as { code?: unknown }).code;
  if (code !== undefined) shape.code = code;
  const cause = (error as { cause?: unknown }).cause;
  if (cause !== undefined) shape.cause = cause instanceof Error ? errorShape(cause) : cause;
  return shape;
}

/** 那一次工具调用的名字与参数：失败的是工具结果消息时，从它前面那条 assistant 里找回来 */
function toolCallOf(
  messages: readonly AgentNS.Message[],
  message: AgentNS.Message | undefined,
): AgentNS.ToolCall | null {
  if (message === undefined) return null;

  const toolCallId = (message as { tool_call_id?: unknown }).tool_call_id;
  if (typeof toolCallId === "string") {
    for (let i = messages.length - 1; i >= 0; i--) {
      const candidate = messages[i]!;
      const call = candidate.tool_calls?.find((item) => item.id === toolCallId);
      if (call !== undefined) return call;
    }
    return null;
  }

  // 失败的是 assistant 自己（模型那边出的错）：它最后那一条调用就是当时在等的东西
  return message.role === "assistant" ? (message.tool_calls?.at(-1) ?? null) : null;
}

function definitionIdOf(agent: Agent): string | null {
  const definition = (agent as { definition?: { id?: unknown } }).definition;
  return typeof definition?.id === "string" ? definition.id : null;
}

/** `JSON.stringify` 会把 `Error` 折成 `{}`：这一层保证消息里带的那个错误仍然是可读的 */
function replacer(_key: string, value: unknown): unknown {
  if (value instanceof Error) return errorShape(value);
  return value;
}
