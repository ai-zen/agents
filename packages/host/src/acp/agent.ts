/**
 * ACP 的那几个方法：入参怎么翻成宿主的那一条过程、失败怎么过线。
 *
 * 帧的读写（一行一条、坏帧答 -32700、批量答 -32600）、方法的派发（没有那一条就 -32601）、
 * 初始化的先后（第一次必须是 `initialize`，之后重复一次只在没发过别的请求时允许）、版本协商
 * 全在 `@agentclientprotocol/sdk` 那一侧：这一层只剩方法名到过程名的映射与失败分类。
 */
import { resolve } from "node:path";

import { coreProcedures } from "@ai-zen/agents-sdk";
import {
  agent,
  methods,
  PROTOCOL_VERSION,
  RequestError,
  type AgentApp,
  type AgentConnection,
  type CancelSessionNotification,
  type CloseSessionRequest,
  type CloseSessionResponse,
  type Implementation,
  type InitializeRequest,
  type InitializeResponse,
  type ListSessionsRequest,
  type ListSessionsResponse,
  type NewSessionRequest,
  type NewSessionResponse,
  type PromptRequest,
  type PromptResponse,
  type ResumeSessionRequest,
  type ResumeSessionResponse,
  type Stream,
  type UpdateSessionNotification,
} from "@agentclientprotocol/sdk/experimental/v2";

import { failureOfCategory, invalidParams } from "./failures.js";
import { HostFailure, type HostConnection, type HostStream } from "./hostClient.js";
import { promptText } from "./promptText.js";

/** 报给编辑器的实现名 */
const AGENT_NAME = "ai-zen";

/** 这一份构建的三个版本号：宿主 / SDK / Core */
export interface Versions {
  readonly host: string;
  readonly sdk: string;
  readonly core: string;
}

/**
 * `info` 里多带的那一格：三格版本号是我们的加料，SDK 的 `Implementation` 不认识它。
 * 线上照样带着（`initialize` 的答复校验只挑它认识的格，不认识的原样发出去），编辑器里
 * 「这是哪一版」那一眼靠它。这一格只许加，已冻结。
 */
type VersionedInfo = Implementation & { versions: Versions };

export class AcpAgent {
  /** 这条连接上已经挂上订阅的那几段会话：同一段只挂一条，EOF 与关会话时逐条退订 */
  private readonly streams = new Map<string, HostStream>();
  /** 连上之后才有：一段会话的更新从这里发回编辑器 */
  private connection: AgentConnection | undefined;

  constructor(
    private readonly host: HostConnection,
    /** 宿主自报的版本号：发现文件上那一格，与 `agents-host version` 说的是同一件事 */
    private readonly version: string,
  ) {}

  /**
   * 把这一条 stdio 连接交给 SDK，走到对端离开为止。
   * 这里会出什么错：不等 `closed` 就返回，进程会在最后一条答复写出去之前退出 —— 编辑器那边
   * 只看到一条莫名的断开。
   */
  async serve(stream: Stream): Promise<void> {
    const app: AgentApp = agent({ name: AGENT_NAME })
      .onRequest(
        methods.agent.initialize,
        this.handled((params: InitializeRequest) => this.initialize(params)),
      )
      .onRequest(
        methods.agent.session.new,
        this.handled((params: NewSessionRequest) => this.newSession(params)),
      )
      .onRequest(
        methods.agent.session.prompt,
        this.handled((params: PromptRequest) => this.prompt(params)),
      )
      .onRequest(
        methods.agent.session.list,
        this.handled((params: ListSessionsRequest) => this.list(params)),
      )
      .onRequest(
        methods.agent.session.resume,
        this.handled((params: ResumeSessionRequest) => this.resume(params)),
      )
      .onRequest(
        methods.agent.session.close,
        this.handled((params: CloseSessionRequest) => this.closeSession(params)),
      )
      // 取消是一条通知：没有答复可给，失败只能留在 stderr 上
      .onNotification(methods.agent.session.cancel, ({ params }) => this.cancel(params));

    const connection = app.connect(stream);
    this.connection = connection;
    await connection.closed;
    this.close();
  }

  /** 对端走了（或者 stdin 结束了）：逐条退订，活跃表清空 */
  close(): void {
    for (const stream of this.streams.values()) stream.stop();
    this.streams.clear();
  }

  /**
   * 一条方法外面那一层：宿主的失败在这一处过线 —— 分类挑码，句子原样放上去，别的按内部错误。
   * 这里会出什么错：不在这里翻，SDK 把每一次宿主失败都按内部错误答（-32603），
   * 「这一段会话不在了」与「宿主自己炸了」在对端就成了同一件事。
   */
  private handled<Params, Response>(
    handler: (params: Params) => Promise<Response>,
  ): (context: { params: Params }) => Promise<Response> {
    return async ({ params }) => {
      try {
        return await handler(params);
      } catch (cause) {
        throw failureOf(cause, params);
      }
    };
  }

  /**
   * 这一份实现是谁。版本那一格 SDK 已经看过：非整数、低于 2 的 `protocolVersion` 都到不了这里
   * （前者 -32602，后者 -32022 并带出这边支持哪几版）。
   *
   * 能力只有 `session: {}` 那一格：`authMethods` 与 `configOptions` 广告了就得把那一整套方法
   * 实现出来。
   */
  private async initialize(params: InitializeRequest): Promise<InitializeResponse> {
    void params;
    const info: VersionedInfo = {
      name: AGENT_NAME,
      version: this.version,
      versions: await this.versionsOfHost(),
    };
    return { protocolVersion: PROTOCOL_VERSION, capabilities: { session: {} }, info };
  }

  /**
   * 身后那台宿主的三个版本号：问 `host.initialize` 那一条。
   * 问不到就只填宿主那一格（来自发现文件，这一格一定有），另两格写 `unknown` —— 那是「这台宿主
   * 不报这两格」的事实，比把 SDK 与 Core 都填成宿主版本诚实。
   * 这里会出什么错：问不到就整条 `initialize` 失败，而这一条是编辑器连上来的第一步 —— 老版本
   * 宿主（它没有 `versions` 那一格）会把整条连接挡在门外。
   */
  private async versionsOfHost(): Promise<Versions> {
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
   * 订阅挂在答之前、并且等它真的挂上才答：答完之后才挂，这两步之间那几片就没有人收。
   * `cwd` 是不是绝对路径由 schema 先卡过；这里只剩这一层自己的两条：不接 MCP 服务器、
   * 不接 systemPrompt。`additionalDirectories` 不看 —— 一段会话只属于这一个目录。
   */
  private async newSession(params: NewSessionRequest): Promise<NewSessionResponse> {
    const servers = params.mcpServers ?? [];
    if (servers.length > 0) {
      throw invalidParams(
        `Cannot create a session: this host connects to no MCP servers, it cannot take the ${servers.length} it was given`,
      );
    }
    if (params.systemPrompt !== undefined && params.systemPrompt !== null) {
      throw invalidParams("Cannot create a session: this host takes no systemPrompt");
    }

    const cwd = params.cwd;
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
  private async prompt(params: PromptRequest): Promise<PromptResponse> {
    const sessionId = params.sessionId;
    const text = promptText(params.prompt);
    const key = params.idempotencyKey;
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
  private async list(params: ListSessionsRequest): Promise<ListSessionsResponse> {
    const wanted = typeof params.cwd === "string" ? resolve(params.cwd) : undefined;

    const spaces = coreProcedures["workspace.list"].output.parse(
      await this.host.query("workspace.list", undefined),
    );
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
  private async resume(params: ResumeSessionRequest): Promise<ResumeSessionResponse> {
    if (params.replayFrom !== undefined && params.replayFrom !== null) {
      throw invalidParams(
        "Cannot resume this session: history replay is not implemented, drop replayFrom",
      );
    }
    const sessionId = params.sessionId;
    coreProcedures["session.resume"].output.parse(
      await this.host.mutate("session.resume", { sessionId }),
    );
    await this.attach(sessionId);
    return {};
  }

  /** 关掉一段：宿主那一条是幂等的，不存在的也回空对象 */
  private async closeSession(params: CloseSessionRequest): Promise<CloseSessionResponse> {
    const sessionId = params.sessionId;
    coreProcedures["session.close"].output.parse(
      await this.host.mutate("session.close", { sessionId }),
    );
    this.detach(sessionId);
    return {};
  }

  /** 取消这一轮：对端收回的是一条通知，失败只能留在 stderr 上 */
  private async cancel(params: CancelSessionNotification): Promise<void> {
    const sessionId = params.sessionId;
    try {
      await this.host.mutate("session.cancel", { sessionId });
    } catch (cause) {
      writeStderr(`acp: cannot cancel session "${sessionId}": ${describe(cause)}`);
    }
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
      (frame) => this.forward(frame),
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

  /**
   * 宿主那一帧就是 `{ sessionId, update }`，与 ACP 的 `session/update` 是同一个形状：
   * 原样转出去，不另造一张映射表。
   * 这里会出什么错：连接已经断了还往里写，写失败只能落在这里 —— 没有别的地方收它。
   */
  private forward(frame: unknown): void {
    const client = this.connection?.client;
    if (client === undefined) return;
    void client
      .notify(methods.client.session.update, frame as UpdateSessionNotification)
      .catch((cause: unknown) => writeStderr(`acp: cannot send an update: ${describe(cause)}`));
  }
}

/**
 * 那条失败过线是什么：句子用我们的成品句原样放上去，码按分类一一对上（表在 `failures.ts`）。
 * 已经是 `RequestError` 的（入参、能力那几条）原样交回去，别把码换掉。
 */
function failureOf(cause: unknown, params: unknown): RequestError {
  if (cause instanceof RequestError) return cause;
  if (!(cause instanceof HostFailure)) {
    return failureOfCategory("internal", describe(cause), undefined);
  }
  const sessionId = sessionIdIn(params) ?? sessionIdIn(cause.details);
  return failureOfCategory(cause.category, cause.message, sessionId);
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
