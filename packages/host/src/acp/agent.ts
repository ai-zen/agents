/** ACP 的那几个方法：入参怎么校验、翻成宿主的哪一条过程、失败怎么过线。 */
import { isAbsolute, resolve } from "node:path";

import { coreProcedures } from "@ai-zen/agents-sdk";

import {
  answer,
  answerError,
  AUTH_REQUIRED,
  Failure,
  INTERNAL_ERROR,
  INVALID_PARAMS,
  INVALID_REQUEST,
  METHOD_NOT_FOUND,
  notify,
  REQUEST_CANCELLED,
  RESOURCE_NOT_FOUND,
  UNSUPPORTED_VERSION,
  type Frame,
  type FrameId,
} from "./jsonrpc.js";
import { HostFailure, type HostConnection, type HostStream } from "./hostClient.js";
import { promptText } from "./promptText.js";

/** 这一条连接上说的协议版本：只有 2 */
const PROTOCOL_VERSION = 2;
/** 报给编辑器的实现名 */
const AGENT_NAME = "ai-zen";

/**
 * 失败分类到码：一一对上，别的分类（含没有分类的）一律按内部错误。
 * 这里会出什么错：全都答 `-32603`，对端于是把「这一段会话不在了」当成宿主自己炸了，
 * 既不重开会话，也不告诉用户该做什么。
 */
const CODE_OF_CATEGORY: Readonly<Record<string, number>> = {
  "invalid-params": INVALID_PARAMS,
  "not-found": RESOURCE_NOT_FOUND,
  unsupported: METHOD_NOT_FOUND,
  cancelled: REQUEST_CANCELLED,
  auth: AUTH_REQUIRED,
  // ACP 没有「此刻改不了」这一档：折成「这一次请求不成立」是这里能给的最近的那个意思，
  // 等这一段停下来再发一次就成立。折成 internal 会让对端报一个不存在的宿主 bug。
  busy: INVALID_PARAMS,
  internal: INTERNAL_ERROR,
};

export class AcpAgent {
  /** 这条连接上已经挂上订阅的那几段会话：同一段只挂一条，EOF 与关会话时逐条退订 */
  private readonly streams = new Map<string, HostStream>();
  /** 成功答过一次 `initialize` 之后为真 */
  private initialized = false;
  /** `initialize` 之外还收到过别的请求：此后再来 `initialize` 就是一次多余的初始化 */
  private pastInitialize = false;

  constructor(
    private readonly host: HostConnection,
    /** 宿主自报的版本号：发现文件上那一格，与 `agents-host version` 说的是同一件事 */
    private readonly version: string,
  ) {}

  async handle(frame: Frame): Promise<void> {
    if (frame.kind === "answer") return;
    if (frame.kind === "unreadable") {
      answerError(null, frame.failure);
      return;
    }
    if (frame.kind === "notification") {
      // 初始化之前的通知一律不接：那时对端还不知道这一边会什么
      if (this.initialized) await this.accept(frame.method, frame.params);
      return;
    }
    await this.request(frame.id, frame.method, frame.params);
  }

  /** stdin 那一头结束了：逐条退订，活跃表清空 */
  close(): void {
    for (const stream of this.streams.values()) stream.stop();
    this.streams.clear();
  }

  private async request(id: FrameId, method: string, params: unknown): Promise<void> {
    if (!this.initialized && method !== "initialize") {
      // 初始化之前来的请求一律按「不是合法请求」答：对端此刻说的那句话还没有一份协商过的含义
      answerError(
        id,
        new Failure(INVALID_REQUEST, `Cannot call "${method}": this connection is not initialized`),
      );
      return;
    }
    if (this.initialized && this.pastInitialize && method === "initialize") {
      answerError(
        id,
        new Failure(
          INVALID_REQUEST,
          "Cannot initialize again: this connection is past initialization",
        ),
      );
      return;
    }
    if (method !== "initialize") this.pastInitialize = true;

    try {
      answer(id, await this.call(method, params));
    } catch (cause) {
      answerError(id, failureOf(cause, params));
    }
  }

  /** 通知那一档：今天只有取消，别的没有答复可给，丢掉 */
  private async accept(method: string, params: unknown): Promise<void> {
    if (method !== "session/cancel") return;
    const sessionId = objectParams(params)["sessionId"];
    if (typeof sessionId !== "string" || sessionId === "") {
      writeStderr(`acp: cannot cancel: sessionId is not a string in ${JSON.stringify(params)}`);
      return;
    }
    try {
      await this.host.mutate("session.cancel", { sessionId });
    } catch (cause) {
      // 取消是一条通知：这一次失败没有地方答，只能留在 stderr 上
      writeStderr(`acp: cannot cancel session "${sessionId}": ${describe(cause)}`);
    }
  }

  private async call(method: string, params: unknown): Promise<Record<string, unknown>> {
    switch (method) {
      case "initialize":
        return await this.initialize(params);
      case "session/new":
        return await this.newSession(params);
      case "session/prompt":
        return await this.prompt(params);
      case "session/list":
        return await this.list(params);
      case "session/resume":
        return await this.resume(params);
      case "session/close":
        return await this.closeSession(params);
      default:
        throw new Failure(
          METHOD_NOT_FOUND,
          `Cannot call "${method}": this agent does not implement it`,
        );
    }
  }

  /**
   * 版本先看：非整数、不在 0..65535 的 `protocolVersion` 是入参不成立，别的参数一概还没读到。
   * 这一版只说 2：对端要更低的版本就是一台说不上话的对端，按不受支持的版本答，并报出这边支持哪几版。
   * 这里会出什么错：对端要 1 也答 2，它以为这边照它的版本说话，此后每一条的字段都对不上。
   *
   * `info.versions` 三格问的是身后那台常驻宿主：这一份构建是哪个版本（宿主 / SDK / Core），
   * 只有它知道 —— `acp` 这个进程可能来自另一份安装。
   */
  private async initialize(params: unknown): Promise<Record<string, unknown>> {
    const requested = objectParams(params)["protocolVersion"];
    if (
      typeof requested !== "number" ||
      !Number.isInteger(requested) ||
      requested < 0 ||
      requested > 65535
    ) {
      throw new Failure(
        INVALID_PARAMS,
        `Cannot initialize: protocolVersion must be an integer from 0 to 65535, got ${JSON.stringify(requested)}`,
      );
    }
    if (requested < PROTOCOL_VERSION) {
      throw new Failure(
        UNSUPPORTED_VERSION,
        `Cannot initialize: protocol ${requested} is not supported, this agent speaks ${PROTOCOL_VERSION}`,
        { requested, supported: [PROTOCOL_VERSION] },
      );
    }

    this.initialized = true;
    /*
     * 能力只有 `session: {}` 那一格：`authMethods` 与 `configOptions` 广告了就得把那一整套方法实现出来。
     * 版本那一格多带三格（宿主 / SDK / Core）：编辑器里「这是哪一版」那一眼靠它，
     * 而宿主自报的那个数（发现文件里同一格）与三格里的 `host` 必须是同一个。
     */
    return {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: { session: {} },
      info: { name: AGENT_NAME, version: this.version, versions: await this.versionsOfHost() },
    };
  }

  /**
   * 身后那台宿主的三个版本号：问 `host.initialize` 那一条。
   * 问不到就只填宿主那一格（来自发现文件，这一格一定有），另两格写 `unknown` —— 那是「这台宿主
   * 不报这两格」的事实，比把 SDK 与 Core 都填成宿主版本诚实。
   * 这里会出什么错：问不到就整条 `initialize` 失败，而这一条是编辑器连上来的第一步 —— 老版本
   * 宿主（它没有 `versions` 那一格）会把整条连接挡在门外。
   */
  private async versionsOfHost(): Promise<{ host: string; sdk: string; core: string }> {
    try {
      const hello = coreProcedures["host.initialize"].output.parse(
        await this.host.query("host.initialize", undefined),
      );
      return hello.versions;
    } catch {
      return { host: this.version, sdk: "unknown", core: "unknown" };
    }
  }

  /**
   * 建一段会话：先把目录认成项目行，再在它下面建会话，最后挂上这一段的更新。
   * 订阅挂在答之前：答完之后才挂，这两步之间那几片就没有人收。
   */
  private async newSession(params: unknown): Promise<Record<string, unknown>> {
    const input = objectParams(params);

    const cwd = input["cwd"];
    if (typeof cwd !== "string" || !isAbsolute(cwd)) {
      throw new Failure(
        INVALID_PARAMS,
        `Cannot create a session: cwd must be an absolute path, got ${JSON.stringify(cwd)}`,
      );
    }
    const servers = input["mcpServers"];
    if (Array.isArray(servers) && servers.length > 0) {
      throw new Failure(
        INVALID_PARAMS,
        `Cannot create a session: this host connects to no MCP servers, it cannot take the ${servers.length} it was given`,
      );
    }
    if (input["systemPrompt"] !== undefined && input["systemPrompt"] !== null) {
      throw new Failure(INVALID_PARAMS, "Cannot create a session: this host takes no systemPrompt");
    }
    // additionalDirectories 不看：一段会话只属于这一个目录

    const workspace = coreProcedures["workspace.ensure"].output.parse(
      await this.host.mutate("workspace.ensure", { cwd }),
    );
    const created = coreProcedures["session.create"].output.parse(
      await this.host.mutate("session.create", { workspaceId: workspace.workspace.id }),
    );
    const sessionId = created.session.id;
    // 建出来的只是一行：投递与订阅都只认活物，不造执行体的话第一句话就会被「这一段没在跑」拒掉
    coreProcedures["session.wake"].output.parse(
      await this.host.mutate("session.wake", { sessionId }),
    );
    await this.attach(sessionId);
    return { sessionId };
  }

  /**
   * 投一句：内容块折成一句话，幂等键原样带过去。
   * 这一步只到「插进去了」为止：后面的流从订阅上走，答里没有它。
   */
  private async prompt(params: unknown): Promise<Record<string, unknown>> {
    const input = objectParams(params);
    const sessionId = sessionIdOf(input);
    const text = promptText(input["prompt"]);
    const key = input["idempotencyKey"];
    if (key !== undefined && key !== null && typeof key !== "string") {
      throw new Failure(INVALID_PARAMS, "Cannot send this prompt: idempotencyKey must be a string");
    }

    const pushed = coreProcedures["session.push"].output.parse(
      await this.host.mutate("session.push", {
        sessionId,
        text,
        ...(typeof key === "string" ? { idempotencyKey: key } : {}),
      }),
    );
    return { messageId: pushed.messageId };
  }

  /**
   * 列会话：一次给完，`cursor` 不看，答里也就没有 `nextCursor`。
   * 行上只有 `workspaceId` 与毫秒：要按 `cwd` 挑，得先在项目表上把目录认成 id；
   * 反过来，答里的 `cwd` 也要 join 一次项目表才有。
   */
  private async list(params: unknown): Promise<Record<string, unknown>> {
    const input = objectParams(params);
    const cwd = input["cwd"];
    if (cwd !== undefined && cwd !== null && (typeof cwd !== "string" || !isAbsolute(cwd))) {
      throw new Failure(
        INVALID_PARAMS,
        `Cannot list sessions: cwd must be an absolute path, got ${JSON.stringify(cwd)}`,
      );
    }

    const spaces = coreProcedures["workspace.list"].output.parse(
      await this.host.query("workspace.list", undefined),
    );
    const wanted = typeof cwd === "string" ? resolve(cwd) : undefined;
    const workspaceId =
      wanted === undefined ? undefined : spaces.find((row) => row.cwd === wanted)?.id;
    // 这个目录还没被认成项目：它名下一段会话都没有
    if (wanted !== undefined && workspaceId === undefined) return { sessions: [] };

    const listed = coreProcedures["session.list"].output.parse(
      await this.host.query("session.list", workspaceId === undefined ? {} : { workspaceId }),
    );
    const cwdOf = new Map(spaces.map((row) => [row.id, row.cwd]));

    const sessions = listed.sessions.flatMap((row) => {
      const rowCwd = cwdOf.get(row.workspaceId);
      // 项目行认不出来的一行报不出 cwd，而那一格是必填：这一行索性不出现，别造一个空串
      if (rowCwd === undefined) return [];
      return [
        {
          sessionId: row.id,
          cwd: rowCwd,
          title: row.name,
          // 行上是 epoch 毫秒，这一格要的是 RFC 3339
          updatedAt: new Date(row.updatedAt).toISOString(),
        },
      ];
    });
    return { sessions };
  }

  /**
   * 接上已经存在的一段：这一路不做历史重放。
   * 带 `replayFrom` 的对端要的是把历史补回来，把它当成「不重放」接下来，它那边的界面就以为
   * 已经补齐了，于是空着；所以带了就按入参不成立拒掉。
   */
  private async resume(params: unknown): Promise<Record<string, unknown>> {
    const input = objectParams(params);
    const sessionId = sessionIdOf(input);
    const replayFrom = input["replayFrom"];
    if (replayFrom !== undefined && replayFrom !== null) {
      throw new Failure(
        INVALID_PARAMS,
        "Cannot resume this session: history replay is not implemented, drop replayFrom",
      );
    }
    coreProcedures["session.resume"].output.parse(
      await this.host.mutate("session.resume", { sessionId }),
    );
    await this.attach(sessionId);
    return {};
  }

  /** 关掉一段：宿主那一条是幂等的，不存在的也回空对象 */
  private async closeSession(params: unknown): Promise<Record<string, unknown>> {
    const sessionId = sessionIdOf(objectParams(params));
    coreProcedures["session.close"].output.parse(
      await this.host.mutate("session.close", { sessionId }),
    );
    this.detach(sessionId);
    return {};
  }

  /**
   * 挂上这一段会话的更新：同一条连接上同一段只挂一条，重复来一次不重订。
   * 等对端确认过这一条流才返回：宿主是收到订阅请求之后才去登记那些监听，而这之前发生的更新
   * 没有人收 —— `session/new` 一答出去客户端就会投第一句，那一片 `user_message` 正好落在这里。
   * 这里会出什么错：每次 `session/new` 都新挂一条，同一段的每一片在线上出现两遍，编辑器的
   * 界面把它拼成两倍的字。
   */
  private async attach(sessionId: string): Promise<void> {
    const attached = this.streams.get(sessionId);
    if (attached !== undefined) {
      await attached.settled;
      return;
    }
    const stream = this.host.subscribe(
      "session.update",
      { sessionId },
      (frame) => {
        // 宿主那一帧本来就是 `{ sessionId, update }`：原样转出去，不另造一张映射表
        notify("session/update", frame);
      },
      (cause) => {
        // 流断了：这条 ACP 连接上没有地方答这一次失败，只留一行；下一次 new/resume 会重挂
        this.streams.delete(sessionId);
        writeStderr(`acp: session "${sessionId}" lost its update stream: ${describe(cause)}`);
      },
    );
    this.streams.set(sessionId, stream);
    await stream.settled;
  }

  private detach(sessionId: string): void {
    this.streams.get(sessionId)?.stop();
    this.streams.delete(sessionId);
  }
}

/**
 * 那条失败过线是什么：句子用我们的成品句原样放上去，码按分类一一对上。
 * `-32002` 带 `data.sessionId`：对端要靠它知道是哪一段会话不在了。
 */
function failureOf(cause: unknown, params: unknown): Failure {
  if (cause instanceof Failure) return cause;
  if (cause instanceof HostFailure) {
    const code =
      cause.category === undefined
        ? INTERNAL_ERROR
        : (CODE_OF_CATEGORY[cause.category] ?? INTERNAL_ERROR);
    const sessionId = sessionIdIn(objectParams(params)) ?? sessionIdIn(cause.details);
    return new Failure(
      code,
      cause.message,
      code === RESOURCE_NOT_FOUND && sessionId !== undefined ? { sessionId } : undefined,
    );
  }
  return new Failure(INTERNAL_ERROR, describe(cause));
}

/** 入参那一格：不是一个对象就当成一份空的，各方法自己缺什么就报什么 */
function objectParams(params: unknown): Record<string, unknown> {
  return typeof params === "object" && params !== null && !Array.isArray(params)
    ? (params as Record<string, unknown>)
    : {};
}

/** 请求里点的那一段会话；缺了或不是一个非空串就是入参不成立 */
function sessionIdOf(input: Record<string, unknown>): string {
  const sessionId = input["sessionId"];
  if (typeof sessionId !== "string" || sessionId === "") {
    throw new Failure(
      INVALID_PARAMS,
      `Cannot name a session: sessionId must be a non-empty string, got ${JSON.stringify(sessionId)}`,
    );
  }
  return sessionId;
}

/** 某个值里带的那一格会话 id：入参与失败细节都用这一份读法 */
function sessionIdIn(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const sessionId = (value as Record<string, unknown>)["sessionId"];
  return typeof sessionId === "string" && sessionId !== "" ? sessionId : undefined;
}

function describe(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function writeStderr(line: string): void {
  process.stderr.write(`${line}\n`);
}
