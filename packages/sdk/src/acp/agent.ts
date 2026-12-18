/**
 * ACP 的那几个方法：入参怎么翻成宿主的那一件事、失败怎么过线。
 *
 * 帧的读写（一行一条、坏帧答 -32700、批量答 -32600）、方法的派发（没有那一条就 -32601）、
 * 初始化的先后（第一次必须是 `initialize`，之后重复一次只在没发过别的请求时允许）、版本协商
 * 全在 `@agentclientprotocol/sdk` 那一侧：这一层只剩方法名到那一件事的映射与失败分类。
 *
 * 调的是域自己那几格服务（`./services.js` 的 `AcpServices`）：同一件事在 tRPC 那个出口上调的
 * 是同一份（`session/procedures.ts` 的 handler 只剩一行），因此两个出口交回的是同一句话、同一个码。
 */
import { resolve } from "node:path";

import { stderrLog } from "../app/ports.js";
import { imageSectionOf } from "../modules/asset/records.js";
import { HostError } from "../link/hostError.js";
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
  type DeleteSessionRequest,
  type DeleteSessionResponse,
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
  type SessionConfigOption,
  type SetSessionConfigOptionRequest,
  type SetSessionTitleRequest,
  type SetSessionTitleResponse,
  type Stream,
  type UpdateSessionNotification,
} from "@agentclientprotocol/sdk/experimental/v2";

import {
  configChoiceOf,
  configFactsOf,
  configOptionsOf,
  ConfigOptionStates,
  sessionConfigFactsOf,
  type SessionConfigFacts,
} from "./configOptions.js";
import { acpFrameUpdatesOf, type AcpUpdate, type AssetBytesOf } from "./dialect.js";
import { failureOfCategory, invalidParams } from "./failures.js";
import {
  elicitationFormAdvertised,
  formAnswerOf,
  formFrameOf,
  formRouteOf,
  FormAsks,
} from "./forms.js";
import type { FormAnswer, FormRequest } from "../modules/form/types.js";
// 从 `failures.js` 直接取，而不从那条子路径的入口取：入口会把 `hostClient.js`（连带着 `ws` 与
// `@trpc/client`）拖进 ACP 这一层的模块图，而这一层一次都不碰连接
import { HostFailure } from "../server-client/failures.js";
import type { HostStream, HostStreamEnd } from "../link/stream.js";
import { promptText, type UploadImage } from "./promptText.js";
import type { SessionView } from "../modules/session/records.js";
import type { AcpServices, Versions } from "./services.js";
import { SessionInfos } from "./notices.js";
import { HeldFrames, replayCompleteFrame, replayCursorOf, replayUpdatesOf } from "./replay.js";
import { ToolCallStates, type AcpToolStatus } from "./tools.js";
import { contextWindowOf, turnEndedIn, UsageStates } from "./usage.js";
import {
  SubagentStates,
  subagentGoneOf,
  subagentUpdateOf,
  type AcpSubagentUpdate,
} from "./subagents.js";
import type { RowChange } from "../modules/session/Sessions.js";

const AGENT_NAME = "ai-zen";

/**
 * `info` 里多带的那一格：三格版本号是我们的加料，SDK 的 `Implementation` 不认识它。
 * 线上照样带着（`initialize` 的答复校验只挑它认识的格，不认识的原样发出去），编辑器里
 * 「这是哪一版」那一眼靠它。这一格只许加，已冻结。
 */
type VersionedInfo = Implementation & { versions: Versions };

interface FirstFrame {
  /** 第一片从宿主到手的那一刻解开；流比片先收场也解开（那一条不会再有片了） */
  readonly firstFrame: Promise<void>;
}

export class AcpAgent {
  /** 这条连接上已经挂上订阅的那几段会话：同一段只挂一条，EOF 与关会话时逐条退订 */
  private readonly streams = new Map<string, HostStream>();
  /** 连上之后才有：一段会话的更新从这里发回编辑器 */
  private connection: AgentConnection | undefined;
  /**
   * 这条连接上的客户端广告了表单能力没有：`initialize` 里 `capabilities.elicitation.form` 那一格。
   * 一条连接记一格（`initialize` 在那条连接上先跑一次），之后每一张挂着的表都按它挑路：
   * 有广告就发 `elicitation/create`，没有就由这一层自己答 `cancel`（见 `forms.ts`）。
   */
  private elicitationForm = false;
  /** 这条连接上已经问出去的那几张表，按（会话，表单 id）—— 见 `forms.ts` 的 `FormAsks` */
  private readonly formAsks = new FormAsks();
  /**
   * 这条连接上每一个工具调用最后发出去的那一档状态，按（会话，toolCallId）—— 见 `tools.ts` 的
   * `ToolCallStates`。状态只进不退：整条消息反复 upsert 的时候，同一份事实重放一次 `pending` 会把
   * 已经跑完的调用退回未完成。
   */
  private readonly toolCallStates = new ToolCallStates();
  /**
   * 重放期间扣住的实时片，按会话 —— 见 `replay.ts` 的 `HeldFrames`。重放的那几片与实时那几片在
   * 线上得分开（协议：`replay_complete` 之前的都是历史），而扣住不等于丢掉，放行时原样回去。
   */
  private readonly heldFrames = new HeldFrames();
  /**
   * 这一段上一次发出去的那一份会话元数据，按会话 —— 见 `notices.ts` 的 `SessionInfos`。`_session` 是
   * 整行变了就发（排队条数一动就一片），每片都重发同一份 `session_info_update` 只是噪声。
   */
  private readonly sessionInfos = new SessionInfos();
  /**
   * 这一段上一次发出去的那张配置表（模型与思考档那两格），按会话 —— 见 `configOptions.ts` 的
   * `ConfigOptionStates`。`_session` 是整行变了就发，而真正的变化只有那两格动了才算。
   */
  private readonly configOptionStates = new ConfigOptionStates();
  /**
   * 这一段最后一次请求的 `prompt_tokens` 与上一次发出去的用量，按会话 —— 见 `usage.ts` 的
   * `UsageStates`。一轮结束那一片 `state_update` 上来时看它该不该补一片 `usage_update`。
   */
  private readonly usage = new UsageStates();
  /**
   * 这一条连接上报过的子会话（`lineage` 指着这一条连接上挂着的某一段的那些会话行），按子会话 id ——
   * 见 `subagents.ts`。`Sessions.watchRows` 每叫一声，这一层现读那一行此刻的样子再报给父会话那一段。
   */
  private readonly subagents = new SubagentStates();
  /** 整张表的变化（`Sessions.watchRows`）：子会话出现、变了、没了都从这一声来；`close()` 摘掉它 */
  private offRows: (() => void) | undefined;
  /**
   * 这条连接上发出去的那一帧链的尾巴：下一帧接在它后面（见 {@link forward}）。
   * 一条链一直往后接，不随一段会话收场而清 —— 发出去的先后是这一条连接上的事，不是哪一段的事。
   */
  private sending: Promise<void> = Promise.resolve();
  /**
   * 这一层自己起、没人 await 的那几笔账：`askForm` 那一问与 `answerForm` 那几次答复。
   * `serve()` 解开之前要先等它们落定 —— 连接断了之后还往 stderr 上写「cannot send an update」就是没等。
   */
  private readonly pending = new Set<Promise<unknown>>();
  /**
   * 这一条连接自己关掉或删掉的那几段（{@link detach} 那一处）：链上还排着的片到这一格就丢。
   *
   * 为什么要这一格：`forward` 把一帧排在 `sending` 后面，而那一帧要现取素材字节（async），
   * 于是「已经排上队、还没发出去」是常态。这中间对端把这一段删了，那几片就成了对端已经丢掉的一段
   * 会话上的更新 —— 它刚说完「这一段删了」，紧接着又收到这一段的 `agent_message`。
   * 重挂上来（{@link attach}）就清掉：那之后这一段又是活的，新的片照发。
   */
  private readonly torn = new Set<string>();

  /**
   * `services` 是这一层要调的那几格域（`./services.js`）：哪些方法、为什么不是按过程名调，那一份文件
   * 开头写着。一条连接一套 `AcpAgent`，而 `services` 指向的域是这台 App 上共享的那几个。
   */
  constructor(private readonly services: AcpServices) {}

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
      .onRequest(
        methods.agent.session.delete,
        this.handled((params: DeleteSessionRequest) => this.deleteSession(params)),
      )
      .onRequest(
        methods.agent.session.setTitle,
        this.handled((params: SetSessionTitleRequest) => this.setTitle(params)),
      )
      .onRequest(
        methods.agent.session.setConfigOption,
        this.handled((params: SetSessionConfigOptionRequest) => this.setConfigOption(params)),
      )
      // 取消是一条通知：没有答复可给，失败只能留在 stderr 上
      .onNotification(methods.agent.session.cancel, ({ params }) => this.cancel(params));

    const connection = app.connect(stream);
    this.connection = connection;
    // 一段子会话何时出现、变了、没了，只有整张表那一声说得出来（`Sessions.watchRows`）
    this.offRows = this.services.sessions.watchRows((change) => this.rowChanged(change));
    await connection.closed;
    this.close();
    // 这一层自己起的账落定之后才解开：`sending` 那条帧链，以及挂着的表单那几问与它们的答复（`pending`）。
    // 不等它们，那几句「cannot send an update」就落到解开之后去了。失败不算错：那几句日志正是失败时写的，
    // 所以用 `allSettled`。链上还会生出新的账（排着的帧走到 `routeForms`），所以落定了还要再看一眼。
    for (;;) {
      await Promise.allSettled([this.sending, ...this.pending]);
      if (this.pending.size === 0) break;
    }
  }

  /**
   * 这一端把这条连接断掉：`serve()` 那一句随之解开（对端关掉 stdin 走的是另一头，那一条自己就散了）。
   *
   * 与 `close()` 不是同一件事：`close()` 清的是这条连接上攒下的那几本账，`serve()` 收场时自己会叫它；
   * 这里断的是 SDK 手上那条连接（`connection.close()`）—— 不叫它，`serve()` 就一直在等一个不会来的
   * 结束。
   */
  shutdown(): void {
    this.connection?.close();
  }

  close(): void {
    for (const stream of this.streams.values()) stream.stop();
    this.streams.clear();
    // 挂在客户端那几问跟着这条连接一起没了：不中止掉，那些请求还留在对端等着一个永远不会到的答复
    this.formAsks.clear();
    this.toolCallStates.clear();
    this.heldFrames.clear();
    this.sessionInfos.clear();
    this.configOptionStates.clear();
    this.usage.clear();
    this.subagents.clear();
    this.offRows?.();
    this.offRows = undefined;
    this.torn.clear();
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
   * 能力只有 `session` 那一格：`authMethods` 与 `configOptions` 广告了就得把那一整套方法
   * 实现出来。
   *
   * 那一格里的 `prompt.image: {}` 是图那一笔：不广告它，规矩的客户端连贴图入口都不给 —— 而这一层
   * 是收的（`promptText` 把 image 块经 `asset.upload` 落成宿主的素材）。`delete: {}` 与 `title: {}`
   * 是那两条超出基线的方法（`session/delete` / `session/set_title`）：不广告它们，客户端里就没有
   * 删一段、改个名字的入口。`systemPrompt: {}` 是 `session/new` / `session/resume` 上那一格
   * `systemPrompt`：`{}` 说的是**只收 `append` 那一档**（`mode` 那一格不广告就是没广告 `override`，
   * 而没广告的模式协议要我们报错）；收不收得下还看那一段的模型是哪一面，那判在宿主。剩下的是基线那几条。
   */
  private async initialize(params: InitializeRequest): Promise<InitializeResponse> {
    this.elicitationForm = elicitationFormAdvertised(params.capabilities);
    const info: VersionedInfo = {
      name: AGENT_NAME,
      version: this.services.versions.host,
      versions: this.services.versions,
    };
    return {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {
        session: { prompt: { image: {} }, delete: {}, title: {}, systemPrompt: {} },
      },
      info,
    };
  }

  /**
   * 订阅挂在答之前、并且等它真的挂上才答：答完之后才挂，这两步之间那几片就没有人收。
   * `cwd` 是不是绝对路径由 schema 先卡过；这里只剩这一层自己的几条：不接 MCP 服务器、
   * 不接 `additionalDirectories`（一段会话只属于一个项目目录，接了却不看，客户端会以为根目录已经
   * 加上了）。`systemPrompt` 只校形状（{@link systemPromptTextOf}）就交给宿主：那一台模型收不收得下
   * 在那里判，收不了的那一次是不建会话的（宿主那一侧的门在 `Sessions.create`）。
   *
   * 挂不上就报错，不答一个 `sessionId`：答出去就等于交回一段没有流的会话，而对端要到「怎么等都没有
   * 更新」时才知道这件事（`unknown` 那一片得排在答复之后才有用，而答复与通知的先后不归这一层管）。
   * 刚建起来的那一段同时收掉（`session.close` 留行与历史，之后再 `session/resume` 仍接得回来）。
   * 这里会出什么错：`session.wake` 之后这一段的活物当场没了（另一个客户端把它关了），订阅被拒，
   * 而这一层照旧答一个 `sessionId` —— 编辑器里一段会话挂着，其实什么都不会再来。
   */
  private async newSession(params: NewSessionRequest): Promise<NewSessionResponse> {
    refuseUnsupportedInputs(params, "create");
    const systemPrompt = await systemPromptTextOf(params.systemPrompt, "create");

    const cwd = params.cwd;
    const workspace = this.services.workspaces.ensure(cwd);
    const created = await this.services.sessions.createIn(
      workspace.id,
      systemPrompt === undefined ? {} : { systemPrompt },
    );
    const sessionId = created.id;
    // 这一张配置表要在 `attach` 之前算好并记上：订阅一挂上宿主就推一片 `_session` 快照，
    // 记过之后那一片不会再补一遍同一张表的 `config_option_update`
    const facts = configFactsOf(created);
    const configOptions = await this.configOptionsFor(facts);
    this.configOptionStates.advance(sessionId, facts, configOptions);
    // 建出来的只是一行：投递与订阅都只认活物，不造执行体的话第一句话就会被「这一段没在跑」拒掉
    await this.services.sessions.wake(sessionId);
    try {
      await this.attach(sessionId);
    } catch (cause) {
      await this.closeUnattached(sessionId);
      throw cause;
    }
    return { sessionId, configOptions };
  }

  /**
   * 投一句：内容块折成这一条投递的 `content`（`promptText`）—— 整句全是文字时是一句话，夹了图就是
   * 一组内容段；幂等键原样带过去。
   *
   * 图那几块在这里落成宿主的素材（{@link uploadImageIn}）：落不了域就是这一条 `session/prompt` 失败
   * （`failureOf` 按宿主的分类过线），不退回成「只发文字」—— 那等于把用户贴的图默默扔了。
   * 这一步只到「插进去了」为止：后面的流从订阅上走，答里没有它。
   */
  private async prompt(params: PromptRequest): Promise<PromptResponse> {
    const sessionId = params.sessionId;
    const content = await promptText(params.prompt, this.uploadImageIn(sessionId));
    const key = params.idempotencyKey;
    const pushed = await this.services.sessions.pushInto(sessionId, {
      content,
      ...(typeof key === "string" ? { idempotencyKey: key } : {}),
    });
    return { messageId: pushed.messageId };
  }

  /**
   * 一张图落成宿主的素材：`asset/upload.ts` 的 `uploadAsset`（`{ base64, mime, sessionId }` → 素材行），
   * 回来的那一行折成正文里的本机图片块（`imageSectionOf`：宽高与名字有就带上，量不出来就不带）。
   *
   * `sessionId` 带上：它决定这份字节落在那一段会话当前那台端点上（那一格的注释在 `asset/upload.ts`：
   * 不给就是「此刻不知道端点」，出网那一刻才查表）。
   *
   * 这里不吞失败：这一口上抛什么，那一条 `session/prompt` 就失败什么 —— 宿主的拒绝（字节超上限、
   * 素材域不收）按分类原句过线。
   */
  private uploadImageIn(sessionId: string): UploadImage {
    return async ({ base64, mime }) => {
      const uploaded = await this.services.assets.upload({ base64, mime, sessionId });
      return imageSectionOf(uploaded);
    };
  }

  /**
   * 列会话：一次给完，`cursor` 不看，答里也就没有 `nextCursor`。
   * 行上只有 `workspaceId` 与毫秒：要按 `cwd` 挑，得先在项目表上把目录认成 id；
   * 反过来，答里的 `cwd` 也要 join 一次项目表才有。
   */
  private async list(params: ListSessionsRequest): Promise<ListSessionsResponse> {
    const wanted = typeof params.cwd === "string" ? resolve(params.cwd) : undefined;

    const spaces = this.services.workspaces.list();
    const workspaceId =
      wanted === undefined ? undefined : spaces.find((row) => row.cwd === wanted)?.id;
    // 这个目录还没被认成项目：它名下一段会话都没有
    if (wanted !== undefined && workspaceId === undefined) return { sessions: [] };

    const listed = await this.services.sessions.listViews(workspaceId);
    const cwdOf = new Map(spaces.map((row) => [row.id, row.cwd]));

    const sessions = listed.flatMap((row) => {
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
   * 接上已经存在的一段。`replayFrom` 给了就先把这一段的历史重放一遍（见 {@link replay}）：
   * 客户端关掉编辑器再打开、点进这段会话时手上是空的，事实全在宿主那一侧 —— 不重放的话界面上
   * 那一段就是一片空白。
   *
   * 游标认不出的按协议拒 `-32602`：换一个游标顶上、或者不重放就接上，对端都会以为历史到齐了，
   * 而它手上其实什么都没有（`replay.ts` 的 `replayCursorOf`）。
   *
   * `cwd` 与 `new` 那一侧同一个口径：一段会话只属于它那一行的项目目录。`new` 是把 `cwd` 认成项目行
   * 再在它下面建会话，所以那一侧「入参的 cwd 就是这一段的家」是建出来的事实；这一侧的会话早就存在，
   * 于是反过来校一遍（见 {@link assertCwd}）。schema 不动：那一格本来就在，只是实现从此看它。
   *
   * 答复之前必有一片这一段的当前状态（协议：`The Agent MUST send a current state_update after any
   * requested history replay and before this response, even without replay`）—— 那一片是宿主在
   * 订阅一挂上时推的（`sessionUpdates` 的快照），这一层靠 {@link sendStateBeforeReply} 等它真的
   * 写出去，两条路（重放与不重放）都等。
   *
   * 答复里还带这**一张整的配置表**（`configOptions`：模型与思考档那两下拉，见 `configOptions.ts`）。
   */
  private async resume(params: ResumeSessionRequest): Promise<ResumeSessionResponse> {
    // MCP 服务器与额外工作区根这两格：`new` 那一侧拒了，这一侧也拒同一句话
    refuseUnsupportedInputs(params, "resume");
    const sessionId = params.sessionId;
    const replay = replayCursorOf(params.replayFrom);
    const systemPrompt = await systemPromptTextOf(params.systemPrompt, "resume");
    // 那一行连 cwd 一起校：行上的 `modelId` / `thinkingLevel` 也是答复里那张表要的两格，
    // 一次查完，不为了它再问一遍 `session.list`
    const row = await this.assertCwd(sessionId, params.cwd);
    await this.services.sessions.resume(sessionId, systemPrompt);
    // 行认不出来就没有那张表可说（那一行上的两格都不知道，不编一份出来）；协议那一格是可选的
    const facts = row === undefined ? undefined : configFactsOf(row);
    const configOptions = facts === undefined ? undefined : await this.configOptionsFor(facts);
    if (facts !== undefined && configOptions !== undefined) {
      this.configOptionStates.advance(sessionId, facts, configOptions);
    }
    if (replay === undefined) {
      const first = await this.attach(sessionId);
      await this.sendStateBeforeReply(first);
      return configOptions === undefined ? {} : { configOptions };
    }
    // 重放这一段：订阅先挂上（不挂的话，重放那几片发完就跳过去，宿主一推就丢），订阅一挂上来的
    // 实时片一起扣住 —— 扣的那一把握在 `attach` 之前，因为那一份状态快照就是这中间来的。
    // 跑完也好、没跑完（读历史失败、挂不上）也好，扣住的都放行：它们是实时片，不是重放的筹码。
    this.heldFrames.hold(sessionId);
    let first: FirstFrame | undefined;
    try {
      first = await this.attach(sessionId);
      await this.replay(sessionId);
    } finally {
      for (const frame of this.heldFrames.release(sessionId)) this.forward(frame);
    }
    // 重放跑完之后再亲眼穿：放行的那几片里就有那一份状态快照，一样得排在答复之前
    await this.sendStateBeforeReply(first);
    return configOptions === undefined ? {} : { configOptions };
  }

  /**
   * 这一段的重放：读历史 → 折 → 一片一片发 → `replay_complete`。这一整段接在 `sending` 那条链
   * 的尾巴上（与实时片同一条链），等它跑完才返回 —— 于是「重放的片 → 收尾那一片 → 扣住的实时片」
   * 这个次序是那条链排的，不是这一处另拍的，答复也因此一定排在 `replay_complete` 之后。
   *
   * 读历史失败照旧上抛：那一条 `session/resume` 就失败，`replay_complete` 不发 —— 协议说发不出它的
   * 重放算「被截断」，不许拿一片收尾假装跑完了。写失败一样上抛：这一片写不出去，这一场重放就
   * 没能跑完。
   *
   * 起头先把这一段的工具调用那笔账清掉：重放是从头走一遍，对端那边是空的 —— 账留着的话，历史里
   * 已经收尾的调用会被「只进不退」当成重放而吃掉，而那几片正是对端等着的那一份（状态与它带的正文）。
   */
  private async replay(sessionId: string): Promise<void> {
    const client = this.connection?.client;
    // 没有连接就没有地方可发（`serve()` 开头就把 connection 记上了，这条路只在连接已经收场时走到）
    if (client === undefined) return;
    const history = await this.services.sessions.historyOf(sessionId);
    const updates = await replayUpdatesOf(history, (assetId) => this.assetBytesOf(assetId));
    const frames = updates.map(
      (one) => ({ sessionId, update: one }) as unknown as UpdateSessionNotification,
    );
    frames.push(replayCompleteFrame(sessionId) as unknown as UpdateSessionNotification);
    this.toolCallStates.forget(sessionId);
    const task = this.sending.then(() => this.sendReplay(client, sessionId, frames));
    // 链本身接得住：这一段没跑完，后面那些片（包括扣住的实时片）照旧得排得上
    this.sending = task.then(
      () => undefined,
      () => undefined,
    );
    await task;
  }

  /** 链上的一段：重放的片连着 `replay_complete` 依次发出去（工具调用那几片照旧过那道账） */
  private async sendReplay(
    client: AgentConnection["client"],
    sessionId: string,
    frames: readonly UpdateSessionNotification[],
  ): Promise<void> {
    for (const frame of frames) {
      if (!this.keeps(sessionId, frame)) continue;
      await client.notify(methods.client.session.update, frame);
    }
  }

  /**
   * 这一段是不是就住在 `cwd` 那个目录里：会话行上只有 `workspaceId`，`cwd` 要 join 一次项目表，
   * 与 `list()` 同一个读法（两张表各查一次）。
   * 行认不出来时不在这里拒：`session.resume` 那一条自己会答 `not-found`，说什么都不如它准 ——
   * 这里插一句就成了同一件事的第二种说法。
   * 这里会出什么错：不校就接上，对端拿着 A 目录的 `cwd` 接到 B 目录的一段会话上，编辑器里那一段
   * 从此显示在错的目录下（它就是按 `session/list` 的 `cwd` 分组显示的）。
   */
  private async assertCwd(sessionId: string, cwd: string): Promise<SessionView | undefined> {
    const wanted = resolve(cwd);
    const listed = await this.services.sessions.listViews();
    const row = listed.find((session) => session.id === sessionId);
    if (row === undefined) return undefined;
    const spaces = this.services.workspaces.list();
    const home = spaces.find((space) => space.id === row.workspaceId)?.cwd;
    // 项目行认不出来时也放过去：这一段在不在、能不能接上，由 `session.resume` 自己说
    if (home === undefined || home === wanted) return row;
    throw invalidParams(
      `Cannot resume session "${sessionId}": it belongs to ${home}, not ${wanted}`,
    );
  }

  /**
   * 关掉一段：先退订，再让宿主拆这一段。
   *
   * 次序是这一步的要点：宿主那一关一拆，这一段的更新流就会**正常跑完**（`sessionUpdates` 的
   * `onClosed` 那一支），那一条走的是 `streamEnded` —— 对端刚说完「关掉这一段」，紧接着再收到
   * 一片 `unknown` 与一行「lost its update stream」，说的是它自己已经知道的事（这一条连接上从此
   * 也不会有谁还等着这一段的片）。退订排在前，`stop()` 那一次收场不叫 `streamEnded`。
   *
   * `Sessions.close` 是幂等的（不存在的也成功），回执是 `{ sessionId }`；这一层不读它，给对端回 `{}`。
   * 这里会出什么错：退订排在后面 —— 自家关掉的路上也会发出那一片与那一行，对端把一次正常收工
   * 看成一次事故；反过来说，宿主这一关如果失败，这一段还在，而这一条连接上它已经没有流了
   *（对端拿到的是失败，再 `session/resume` 就重挂回来）。
   */
  private async closeSession(params: CloseSessionRequest): Promise<CloseSessionResponse> {
    const sessionId = params.sessionId;
    this.detach(sessionId);
    await this.services.sessions.close(sessionId);
    return {};
  }

  /**
   * 次序照 {@link closeSession} 的先例（自己动手的事先退订）：不退订的话，宿主删行那一刻这一段的流
   * 会走 `streamEnded` —— 对端刚说完「删掉这一段」，紧接着又收到一片 `_session: null` 与一行
   * 「lost its update stream」，说的都是它自己已经知道的事。
   *
   * `Sessions.delete` 是幂等的（不存在的 id 也成功，回四个 0）；那一段还在不在由它答，
   * 这一层不另判一道。这里会出什么错：退订排在前面，那一次删除如果失败，这一段还在，而这条连接
   * 上它已经没有流了 —— 对端拿到失败，再 `session/resume` 就重挂回来。
   */
  private async deleteSession(params: DeleteSessionRequest): Promise<DeleteSessionResponse> {
    const sessionId = params.sessionId;
    this.detach(sessionId);
    await this.services.sessions.delete(sessionId);
    return {};
  }

  /**
   * 给一段会话改名：交 `Sessions.rename`，答复里那一格是**它存下来的那个名字**（它先
   * `trim()` 过，与请求里那一份未必逐字相同 —— 协议要的就是这个值，客户端该显示它而不是自己发过的
   * 那一份）。
   *
   * 空名字与不存在的会话这一层不另判：`Sessions.rename` 自己交 `invalid-params`（`failureOf` 折成
   * `-32602`）与 `not-found`（折成 `-32002` 并带上 `data.sessionId`）—— 同一句判据两处写，迟早两样。
   */
  private async setTitle(params: SetSessionTitleRequest): Promise<SetSessionTitleResponse> {
    const renamed = await this.services.sessions.rename(params.sessionId, params.title);
    return { title: renamed.name };
  }

  private async cancel(params: CancelSessionNotification): Promise<void> {
    const sessionId = params.sessionId;
    try {
      await this.services.sessions.cancel(sessionId);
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
   *
   * 表里那一条**已经收场**（`ended`）时重挂。这一段被别的路径关掉时正是这条路（另一个客户端
   * `session.close`、`handoff` 换手把它换了、宿主重启之后行还在但活物没了）：不重挂的话，
   * 同一条连接上再 `session/resume` 一片更新都收不到，界面上会话还在，其实什么都不会再来。
   *
   * 等回来的是一条**已经收场**的流（订阅当场被拒、或者宿主没了）就上抛：这一条连接上没有流可挂，
   * 不能装作挂上了。抛什么见 {@link attachFailure}。
   *
   * 新挂上一条时交回那一格（{@link FirstFrame}）：这一条流的**第一片**（宿主的当前状态快照，
   * `sessionUpdates` 在循环之前就 yield 了它）从宿主到手的那一刻解开。`session/resume` 靠它排答复的
   * 次序（{@link sendStateBeforeReply}），其余调用方不关心就走开了。流比片先收场时也解开：那一条
   * 不会再有任何片了，等下去只是白等。本来就已经挂着的那一段没有新流，交回 `undefined`。
   *
   * 那一格包在一个对象里而不是直接交回 promise：async 函数会把嵌套的 promise 展平，`await attach()`
   * 于是等的是「第一片到了」而不是「挂上了」—— 两件事在重放那一条路上差得很远。
   */
  private async attach(sessionId: string): Promise<FirstFrame | undefined> {
    // 重挂上来：这一段又是活的了（`detach` 那一格记的是「这条连接自己把它关了」）
    this.torn.delete(sessionId);
    const attached = this.streams.get(sessionId);
    if (attached !== undefined && !attached.ended) {
      await attached.settled;
      return undefined;
    }
    // 已收场的那一条先摘掉：表里这一格从此刻起只说「现在挂着的那一条」
    this.streams.delete(sessionId);
    /**
     * 这一条流在收场之前有没有真的挂上过：它决定要不要把「看不到了」告给对端。
     * 没挂上的那一次，请求本身已经以失败告终（`attach` 上抛），再补一片 `unknown` 说的是一个对端
     * 还没拿到的会话 —— 那一片只能落在它的「不认识的 sessionId」那一格里。
     */
    let alive = false;
    let outcome: HostStreamEnd | undefined;
    // 订阅是异步的：判死之后正在重新发现时，它等到「落在哪一条连接上」定下来 —— 那一段挂在旧 url
    // 上等于什么都不会再来。链接已经收场、或者手上那一条判死了又没能换掉，这里当场失败，`attach`
    // 把「这一段没能接上」上抛，对端下一次 `session/resume` 再来。
    let firstFrameArrived: () => void = () => {};
    const firstFrame = new Promise<void>((resolve) => {
      firstFrameArrived = resolve;
    });
    const stream = await this.services.sessions.watch(
      sessionId,
      (frame) => {
        // 先入链再解开那一等：等它的人随后去排 `this.sending` 时，这一片已经在链上了
        this.forward(frame);
        firstFrameArrived();
      },
      (end) => {
        outcome = end;
        // 这一条流不会再有片了（收场那一种）：等它的人不该一直挂着
        firstFrameArrived();
        this.streamEnded(sessionId, end, alive);
      },
    );
    this.streams.set(sessionId, stream);
    await stream.settled;
    alive = !stream.ended;
    if (!alive) throw attachFailure(sessionId, outcome);
    // 这一段挂上了：它名下已经有的子会话先报一遍（重挂回来时也是从头报，账在 `forgetSession` 里清过）
    this.reportChildren(sessionId);
    return { firstFrame };
  }

  /**
   * 答复之前先把这一段的当前状态交出去（`ResumeSessionResponse` 那一句：重放与否都得有一片
   * `state_update` 排在答复之前）。
   *
   * 那一片是宿主在订阅挂上那一刻推的快照（`sessionUpdates` 在循环之前就 yield 了它），不是这一层
   * 编的 —— 这里只是**等**：`first` 等到它从宿主到手，`this.sending` 再等到它真的写出去（折算那一拍
   * 是 async 的，排上链不等于已经发了）。不重放那一条路上之前什么都没扣，等完它就已经到对端；
   * 重放那一条路上它是被扣住的片之一，放行完再等，它因此排在 `replay_complete` 之后
   * （协议要的正是这个次序）。
   *
   * `first` 是 `undefined` 时（这一段本来就已经挂着，没有新流，宿主也不会再推一份快照）只排空链：
   * 那一份早在挂上那条流的时候就给过，此刻也没有更新的可说。
   */
  private async sendStateBeforeReply(first: FirstFrame | undefined): Promise<void> {
    if (first !== undefined) await first.firstFrame;
    await this.sending;
  }

  /**
   * 刚建起来就挂不上的那一段收掉：这一层已经没有谁会用它的活物了。
   * `session.close` 留行与历史，所以对端之后仍能 `session/resume` 接回来；失败只记一行，
   * 不盖住原来那条 —— 对端要知道的是「这一段没能接上」，不是收尾那一步又出了什么。
   */
  private async closeUnattached(sessionId: string): Promise<void> {
    try {
      await this.services.sessions.close(sessionId);
    } catch (cause) {
      writeStderr(`acp: cannot close session "${sessionId}" it never attached: ${describe(cause)}`);
    }
  }

  /**
   * 那一条流在这一条 ACP 连接上收场了：摘表、记一行、把这件事告诉对端。
   *
   * 两种收场走同一处，日志措辞要分得开：`broke` 是实现报的失败（这一段不在了），`ended` 是那条流
   * 正常跑完了（这一段被拆掉）。因为这两种失败上层要查的东西完全不同，所以句子里分开写。
   *
   * 为什么要告诉对端：这一段此后在这一条连接上一片更新都不会有，而这条连接自己什么都没做。
   * 我们广告过的能力只有 `capabilities.session` 那几条基线方法加 `prompt.image`（`initialize` 那一格），
   * 「这一段结束了」在 ACP 里没有一条方法 —— 能用的只有 `session/update`，它里面的 `state_update`
   * 有一格说的正是这件事：`state: "unknown"`（SDK 的 `UnknownStateUpdate`：Agent 再也观察不到这一
   * 段的前台活动时，报的就是它；对端据此不再把先前那个状态当成「此刻正在发生」）。`idle` 不行：
   * 那是在说这一段闲下来了、等下一句，而它已经不在这条连接上了。
   *
   * `alive` 是「这一条流收场之前真的挂上过没有」：没挂上过的不补这一片，那一次请求（`session/new` /
   * `session/resume`）已经以失败告终，对端手里没有这个 `sessionId`。
   *
   * 不自动重挂：`session.update` 那一条订阅先要有一段活物（`Sessions.running`），
   * 一段被别人关掉的会话重挂只会立刻再失败一次、再报一片 `unknown`，对端一圈都没动就换来一串来回。
   * 因此重挂留给对端下一次 `session/new` / `session/resume`。
   *
   * 这一段挂着的表也在这里一并收掉（`forgetSession` 里调 `formAsks.forget`）：流没了之后这一条连接上再也不会有这一段的
   * `_form` 下来，留在表里的那几格既等不到那个答复，也不会因为「它不在了」而被中止。
   */
  private streamEnded(sessionId: string, end: HostStreamEnd, alive: boolean): void {
    const attached = this.streams.get(sessionId);
    // 只摘已经收场的那一条：这一段可能已经被 `attach()` 换成了新的一条
    if (attached !== undefined && attached.ended) this.streams.delete(sessionId);
    this.forgetSession(sessionId);
    writeStderr(
      end.kind === "completed"
        ? `acp: session "${sessionId}" lost its update stream (ended): the host finished it, no more updates until session/resume`
        : `acp: session "${sessionId}" lost its update stream (broke): ${describe(end.cause)}`,
    );
    if (!alive) return;
    this.forward({
      sessionId,
      update: { sessionUpdate: "state_update", state: "unknown" },
    } satisfies UpdateSessionNotification);
  }

  /**
   * 关掉这一段：退订并摘表。`stop()` 要求的那一次收场不叫 `streamEnded` —— 那是这边要的收场
   *（`session/close` 已经先说过了），再补一片 `unknown` 与一行「lost」说的是一个已经不存在的问题。
   *
   * 这一段挂着的表也在这里收掉（`forgetSession` 里调 `formAsks.forget`）：`stop()` 不会叫 `streamEnded`，于是那几格
   * 状态不跟着清就没人清了 —— 对端那边还挂着一问，宿主那一边的表也随这一关而没了。
   */
  private detach(sessionId: string): void {
    this.streams.get(sessionId)?.stop();
    this.streams.delete(sessionId);
    // 这一条连接自己把这一段关了/删了：链上还排着的那几片不再发（见 {@link torn}）
    this.torn.add(sessionId);
    this.forgetSession(sessionId);
  }

  /**
   * 这一段在本地的那几笔账，一处收干净：表单那几格、工具调用那几格、会话元数据那几格，以及重放
   * 扣住而还没放行的片。
   *
   * 为什么收到一处：一条流收场（`streamEnded`）、退订关一段（`detach`）、删一段（`deleteSession`）
   * 三件事都要把它们收掉 —— 各写一份的话，往后添一笔账就有一处漏，而漏了不会有任何报错。
   */
  private forgetSession(sessionId: string): void {
    this.formAsks.forget(sessionId);
    this.toolCallStates.forget(sessionId);
    this.sessionInfos.forget(sessionId);
    this.configOptionStates.forget(sessionId);
    this.usage.forget(sessionId);
    // 它名下那几段子会话的账一起清：这一段挂回来时从头报一遍（`SubagentStates.forgetParent`）
    this.subagents.forgetParent(sessionId);
    // 扣住的片也一齐丢：这一段已经不在了（或者流收场了），它们没有去处
    this.heldFrames.release(sessionId);
  }

  /** 记一笔挂着的账：它落定（成或败）就自己从册上摘掉 */
  private track(task: Promise<unknown>): void {
    this.pending.add(task);
    void task.then(
      () => this.pending.delete(task),
      () => this.pending.delete(task),
    );
  }

  /**
   * 宿主那一帧是 `{ sessionId, update }`，外层与 ACP 的 `session/update` 同形；`update` 里面只有
   * 那两条消息变体不同形（宿主这一侧是内核整条消息，ACP 那一侧是正文块数组），折算见
   * {@link translated}。其余十二个变体原样转：`agent_message_chunk` / `agent_thought_chunk` 本来
   * 就是 ACP 的名字与形状，`_` 前缀那几个是 ACP 给实现自留的扩展位。
   * 这里会出什么错：连接已经断了还往里写，写失败只能落在这里 —— 没有别的地方收它。
   *
   * 一帧一帧排在这一条链（{@link sending}）上：折算里本机素材图要现取字节，一帧折多久不一定，
   * 而 ACP 的这几条更新有先后 —— 两条消息的 upsert 换个次序，对端拼出来的就是另一条话。链上的下一
   * 帧等前一帧折完、发完才动。`streamEnded` 补发的那一片 `unknown` 也走这一条口（它调的就是
   * 这里），不另开一条路。
   *
   * 表单那一片除了照旧整份转给客户端，还要再走一遍 `_form` 那一支（{@link routeForms}）：认得这个值
   * 的那一端拿到的那一片与从前逐字相同（它自己画表），认不得的那一端靠的是那一次 `elicitation/create`
   * 或者这一层替它答的 `cancel`。两件事各自独立：转出去的那一片失败只记一行，`_form` 那一支出什么
   * 意外也不能让这一条流断掉。
   */
  private forward(frame: unknown): void {
    const client = this.connection?.client;
    if (client === undefined) return;
    // 重放期间这一段的实时片先扣着（`replay.ts` 的 `HeldFrames`）：放行时它们会再走一次这里，
    // 于是排在 `replay_complete` 之后的那条链上
    const sessionId = sessionIdIn(frame);
    if (sessionId !== undefined && this.heldFrames.take(sessionId, frame)) return;
    this.sending = this.sending.then(() => this.sendFrame(client, frame));
  }

  /**
   * 链上的一帧：折出来那几片一片一片发出去，再起这一帧要在 ACP 上做的别的事（表单那一支）。
   * 一帧不是只出一片：一条带工具调用的整消息就是「消息那一片 ＋ 几个调用那几片」，依次发出去，
   * 次序就是 `dialect.ts` 的 `acpFrameUpdatesOf` 定的那个。
   *
   * 工具调用那一片还要过一道账（{@link keeps}）：状态只进不退。
   * 这里不抛：链上断一截，后面的每一帧就跟着静默地不发（`.then` 接着的是一个拒了的 promise），
   * 而对端看到的是一条莫名的静默。写失败与折算失手都只落一行 stderr。
   */
  private async sendFrame(client: AgentConnection["client"], frame: unknown): Promise<void> {
    const sessionId = sessionIdIn(frame);
    // 这一段是这条连接自己关掉/删掉的（`deleteSession` / `closeSession` 开头那一步）：这一帧
    // 排上队之后才发生的那件事，它已经没有去处
    if (this.tornDown(sessionId)) return;
    try {
      // 一条定稿的回话带着它那次请求的 `prompt_tokens`：记下（一轮结束那一片上来时才发 `usage_update`）
      if (sessionId !== undefined) this.usage.note(sessionId, frame);
      for (const notification of await translated(frame, (assetId) => this.assetBytesOf(assetId))) {
        // 折算那一拍要现取素材字节，这中间这一段可能已经被删了 —— 发之前再认一次
        if (this.tornDown(sessionId)) return;
        if (sessionId !== undefined && !this.keeps(sessionId, notification)) continue;
        await client.notify(methods.client.session.update, notification);
      }
      // `_session` 那一帧之后：模型或思考档变了就补一片 `config_option_update`（整份替换）
      if (sessionId !== undefined) await this.announceConfigOptions(client, sessionId, frame);
      // 一轮结束（宿主在批尾发的那一片 `state_update`）之后：报一次上下文用量
      if (sessionId !== undefined) await this.announceUsage(client, sessionId, frame);
    } catch (cause) {
      writeStderr(`acp: cannot send an update: ${describe(cause)}`);
    }
    this.routeForms(client, frame);
  }

  /**
   * 一轮结束那一片 `state_update` 之后补一片 `usage_update`（`usage.ts` 那个文件头说了三格各是什么）。
   *
   * `used` 是上一次请求的 `prompt_tokens`（`UsageStates` 在 `agent_message` 那一帧上记下的），`size` 是
   * 这一段此刻那台模型声明的 `contextWindow`（`ConfigOptionStates` 记着的那两格，`_session` 一变就跟着
   * 变）。两样都跟上一次发出去的逐格相同就不发；`cost` 没有事实，不带。
   */
  private async announceUsage(
    client: AgentConnection["client"],
    sessionId: string,
    frame: unknown,
  ): Promise<void> {
    if (!turnEndedIn(frame)) return;
    const update = this.usage.take(sessionId, this.contextWindowOf(sessionId));
    if (update === undefined) return;
    await client.notify(methods.client.session.update, {
      sessionId,
      update,
    } as unknown as UpdateSessionNotification);
  }

  /** 这一段此刻那台模型的上下文窗口；这一段的模型不知道、或者模型没声明那一格，就是 `undefined` */
  private contextWindowOf(sessionId: string): number | undefined {
    const facts = this.configOptionStates.factsOf(sessionId);
    if (facts === undefined || facts.modelId === null) return undefined;
    return contextWindowOf(facts.modelId, this.services.textModels());
  }

  /**
   * 这一段是不是这条连接自己关掉 / 删掉了（{@link torn}）：是的话链上那几片没有地方可发。
   */
  /**
   * 整张表上有一行变了（`Sessions.watchRows` 那一声）：它若是这一条连接上挂着的某一段的子会话
   * （`lineage` 指着那一段），就在链上现读它此刻那一份，再报给那一段（`subagents.ts`）。
   *
   * 行已经没了（`row: null`）那一条没有 `lineage` 可读：它是不是某一段的子会话只能问这一层的账
   * （`SubagentStates.parentOf`），已经报过的才撤得回报告。
   */
  private rowChanged(change: RowChange): void {
    if (change.row === null) {
      const parentId = this.subagents.parentOf(change.sessionId);
      if (parentId === undefined || !this.streams.has(parentId)) return;
      this.subagents.forgetChild(change.sessionId);
      this.forward({ sessionId: parentId, update: subagentGoneOf(change.sessionId) });
      return;
    }
    const parentId = change.row.lineage;
    if (parentId === null || !this.streams.has(parentId)) return;
    this.reportChild(parentId, change.sessionId);
  }

  /**
   * 这一段名下此刻已经有的子会话（`lineage === 这一段`）：一段报一条。挂上来时（`attach`）走这一处。
   *
   * 排在链上：报要等一次 `listViews`，而排在它前面那几帧还没发完 —— 不等就报会插到它们中间去。
   */
  private reportChildren(parentId: string): void {
    this.sending = this.sending.then(async () => {
      try {
        // 排到这一拍时这一段可能已经不在这一条连接上了（这一趟中间被关了）
        if (!this.streams.has(parentId)) return;
        for (const view of await this.services.sessions.listViews()) {
          if (view.lineage === parentId) this.sendSubagent(parentId, view);
        }
      } catch (cause) {
        writeStderr(`acp: cannot report the sub-sessions of "${parentId}": ${describe(cause)}`);
      }
    });
  }

  /**
   * 一个子会话变了：在链上现读它此刻那一份（`Sessions.viewOf`）再报给那一段父会话。
   * 读不到（行刚被删了：`not-found`）就走「撤掉报告」那一支；已经撤过的不再撤第二遍。
   */
  private reportChild(parentId: string, childId: string): void {
    this.sending = this.sending.then(async () => {
      try {
        if (!this.streams.has(parentId)) return;
        this.sendSubagent(parentId, await this.services.sessions.viewOf(childId));
      } catch (cause) {
        if (cause instanceof HostError && cause.category === "not-found") {
          if (this.subagents.parentOf(childId) === undefined) return;
          this.subagents.forgetChild(childId);
          this.forward({ sessionId: parentId, update: subagentGoneOf(childId) });
          return;
        }
        writeStderr(`这一段的子会话「${childId}」没报成（父会话「${parentId}」）：${describe(cause)}`);
      }
    });
  }

  /** 报一份子会话状态给那一段父会话：与上一次发出去的逐格相同就不发（`SubagentStates.advance`） */
  private sendSubagent(parentId: string, view: SessionView): void {
    const cwd = this.services.workspaces.list().find((one) => one.id === view.workspaceId)?.cwd;
    const update: AcpSubagentUpdate = subagentUpdateOf(view, cwd);
    if (!this.subagents.advance(parentId, update)) return;
    this.forward({ sessionId: parentId, update });
  }

  private tornDown(sessionId: string | undefined): boolean {
    return sessionId !== undefined && this.torn.has(sessionId);
  }

  /**
   * 这一段的配置表（模型与思考档那两下拉，见 `configOptions.ts`）：模型候选来自 `models.text.list`，
   * 行上那两格从给的那一份读。
   *
   * 候选取宿主的清单而不自己拼：那一张表里哪几台模型此刻用得了，是配置域的事（出厂那几条 + 库里
   * 那几条 + 用户改过的），这一层只读。
   */
  private async configOptionsFor(facts: SessionConfigFacts): Promise<SessionConfigOption[]> {
    return configOptionsOf(facts, this.services.textModels());
  }

  /**
   * `_session` 那一帧进链后的那一步：行上 `modelId` / `thinkingLevel` 变了就重算那张表，
   * 与上一次发出去的那一份不同才补一片 `config_option_update`（协议：整份替换）。
   *
   * 为什么从 `_session` 上读而不是等到谁问：客户端没有方法问「此刻那张表是什么」——
   * 换模型的人可能在别处（CLI、桌面端），那一片是它唯一能知道这件事的途径。
   * 行上那两格没动时连宿主都不问（`unchanged`）：`_session` 是整行变了就发，排队条数一动也一片。
   */
  private async announceConfigOptions(
    client: AgentConnection["client"],
    sessionId: string,
    frame: unknown,
  ): Promise<void> {
    const update = updateIn(frame);
    const facts = sessionConfigFactsOf(update);
    if (facts === undefined) return;
    if (this.configOptionStates.unchanged(sessionId, facts)) return;
    const configOptions = await this.configOptionsFor(facts);
    if (!this.configOptionStates.advance(sessionId, facts, configOptions)) return;
    await client.notify(methods.client.session.update, {
      sessionId,
      update: { sessionUpdate: "config_option_update", configOptions },
    } as unknown as UpdateSessionNotification);
  }

  /**
   * 换一格配置：`configId` 认得就交给宿主的 `session.setModel`（模型那格传 `modelId`、思考那格传
   * `thinkingLevel`、「跟随定义」那一格传 `null`），答复里带**整张表**（协议：那一份把客户端手里的
   * 整份换掉）。
   *
   * 这一层只认 `configId` 认不认得、`value` 是不是 `{ type: "id" }` 那一支（`configChoiceOf`）——
   * 值合不合法（那台模型有没有这一档、配置里有没有这台模型）是宿主的判据，它已经会拒。
   * 宿主那一趟回来的是那一段的新行，表就按它重算：换模型之后思考档的候选跟着变，一份里两格一起动。
   */
  private async setConfigOption(
    params: SetSessionConfigOptionRequest,
  ): Promise<{ configOptions: SessionConfigOption[] }> {
    const sessionId = params.sessionId;
    const choice = configChoiceOf(params);
    const changed = await this.services.sessions.setModel(sessionId, choice);
    const facts = configFactsOf(changed);
    const configOptions = await this.configOptionsFor(facts);
    this.configOptionStates.advance(sessionId, facts, configOptions);
    return { configOptions };
  }

  /**
   * 这一片要不要发出去：两档各过各的账，其余的片照旧。
   *
   * - `tool_call_update`：同档重放与倒退都不发（{@link ToolCallStates}），于是收尾那一档与它带的
   *   `content` 只出一次；
   * - `session_info_update`：与上一份逐格相同就不发（{@link SessionInfos}）—— 它跟着 `_session` 走，
   *   而 `_session` 是整行变了就发（排队条数一动就一片）。
   *
   * 形状不对的那两档（不是这一层折出来的）原样发：它坏在哪一格，读的人自己看得见。
   */
  private keeps(sessionId: string, notification: UpdateSessionNotification): boolean {
    const update = (notification as { update?: unknown }).update;
    if (typeof update !== "object" || update === null) return true;
    const record = update as Record<string, unknown>;
    if (record["sessionUpdate"] === "session_info_update") {
      const title = record["title"];
      const updatedAt = record["updatedAt"];
      return this.sessionInfos.advance(sessionId, {
        ...(typeof title === "string" ? { title } : {}),
        ...(typeof updatedAt === "string" ? { updatedAt } : {}),
      });
    }
    if (record["sessionUpdate"] !== "tool_call_update") return true;
    const toolCallId = record["toolCallId"];
    const status = record["status"];
    if (typeof toolCallId !== "string" || typeof status !== "string") return true;
    return this.toolCallStates.advance(sessionId, toolCallId, status as AcpToolStatus);
  }

  /**
   * 按素材 id 取一份字节：`asset/upload.ts` 的 `assetBytesOf`（判据与两句「不在」都在那一处），
   * 交给 `dialect.ts` 的那一口（{@link AssetBytesOf}）。
   *
   * 取不到就交回 `undefined`，那边据此退一句文字占位：素材已删（`not-found`）是很常的一条路，
   * 不值得为它记一行；别的失败（存储读不出来）要说得出这一份为什么没跟着发出去。
   * 这里会出什么错：把失败上抛，一帧里的一张图就能把整条链上后面全部更新卡住。
   */
  private async assetBytesOf(
    assetId: string,
  ): Promise<{ mime: string; base64: string } | undefined> {
    try {
      return await this.services.assets.bytesOf(assetId);
    } catch (cause) {
      const deleted = cause instanceof HostFailure && cause.category === "not-found";
      if (!deleted) {
        writeStderr(`acp: cannot read the bytes of asset "${assetId}": ${describe(cause)}`);
      }
      return undefined;
    }
  }

  /**
   * 一片 `_form`（整份挂着的那几张）进来：这一拍在 ACP 上要起的事。
   *
   * 先 `retain` 再 `claim`：`retain` 中止并忘掉「手上记着、而这一片里已经没有」的那几张（别处答了、
   * 那一段没了），`claim` 只给这一片里新出现的那一张发中止器 —— 同一张表会随每一次变化重发，
   * 已经问过的那一张不再问第二个 `elicitation/create`。
   *
   * 这里不等任何异步：一帧一片的次序靠的就是这一步同步返回（`forward` 那一段话），表的答复走
   * {@link askForm} 里那一串 promise。
   */
  private routeForms(client: AgentConnection["client"], frame: unknown): void {
    const shown = formFrameOf(frame);
    if (shown.kind === "other") return;
    if (shown.kind === "broken") {
      // 这一片读不出那几张表，于是这一张表在这条连接上没有着落（回合会一直等）—— 只有 stderr
      // 上说得出这件事，放过它就什么痕迹都没有
      writeStderr(`acp: cannot read the forms in an update: ${shown.why}`);
      return;
    }
    this.formAsks.retain(
      shown.sessionId,
      shown.forms.map((form) => form.id),
    );
    for (const form of shown.forms) {
      const controller = this.formAsks.claim(shown.sessionId, form.id);
      // 这一张已经问过了：这一片是对它的重发，对端那边已经有那一问（或者已经有人答过）
      if (controller === undefined) continue;
      this.askForm(client, form, controller);
    }
  }

  /**
   * 问一张表，或者在这一层把它答掉。两路，两路都不让那一回合挂住（issue #2 的病就是挂着）：
   *
   * - 广告了表单能力：发一份 `elicitation/create`（`forms.ts` 的 `formRouteOf` 折出来的那一份），
   *   答复到了折成 `form.answer` 的入参交给宿主；
   * - 没广告，或者这张表折不成 ACP 那一份：这一层自己答 `{ action: "cancel" }`。这一条连接上没有
   *   能填它的人 —— 与 `plugins/mcp/McpElicitation.ts` 那句折叠是同一句话。
   *
   * 这里不等：答复是一次往返，`forward` 一帧一片地同步发出去，由这一串 promise 自己收尾（记在
   * {@link pending} 上，`serve()` 收场时等它们落定才解开）。
   *
   * 这里会出什么错：对端那一问失败（方法不认识、连接断了、它照 schema 说 -32602 画不出这张表）时，
   * 宿主那一侧的表还挂着等答复，所以这里把它答成 `cancel`，另记一行 —— 不答它那一回合就一直等着。
   * 那一问被中止了（{@link FormAsks} 那一格，表没了或者这一段收场了）时答复直接丢掉：宿主那一边
   * 已经有过答案，再交一次落在 `form-missing` 上。
   */
  private askForm(
    client: AgentConnection["client"],
    form: FormRequest,
    controller: AbortController,
  ): void {
    const route = formRouteOf(form, this.elicitationForm);
    if (route.kind === "cancel") {
      writeStderr(`acp: form "${form.id}" is answered "cancel" here: ${route.reason}`);
      this.track(this.answerForm(form.id, { action: "cancel" }));
      return;
    }
    this.track(
      client
        .request(methods.client.elicitation.create, route.params, {
          // 中止它靠这个信号：SDK 见到 abort 会给对端发一条 `$/cancel_request`（`dist/core/jsonrpc.js`
          // 的 `prepareRequest`）。`stopWaitingOnCancel` 让这一串 promise 当场结束，于是下面那个
          // 分支不用一直挂到对端响一声
          cancellationSignal: controller.signal,
          stopWaitingOnCancel: true,
        })
        .then(
          (response) => {
            const answer = formAnswerOf(response);
            if (answer === undefined) {
              writeStderr(
                `acp: the answer for form "${form.id}" holds a value that cannot go back to the host`,
              );
              this.track(this.answerForm(form.id, { action: "cancel" }));
              return;
            }
            this.track(this.answerForm(form.id, answer));
          },
          (cause: unknown) => {
            // 这一问被中止了：宿主那一边已经有过答案（表被别处答了、或者这一段收场了）
            if (controller.signal.aborted) return;
            writeStderr(`acp: cannot ask the client for form "${form.id}": ${describe(cause)}`);
            this.track(this.answerForm(form.id, { action: "cancel" }));
          },
        ),
    );
  }

  /**
   * 把一份答复交给宿主（`form.answer`）。失败只记一行：这张表多半已经不在了（别处答过、这一段
   * 没了），那一条路的码是 `form-missing` —— 那不是这一层的故障，更不该把这条连接搞崩。
   */
  private async answerForm(formId: string, answer: FormAnswer): Promise<void> {
    try {
      await this.services.forms.answer(formId, answer);
    } catch (cause) {
      writeStderr(`acp: cannot answer form "${formId}": ${describe(cause)}`);
    }
  }
}

/**
 * 宿主那一帧换成 ACP 的那几帧（一帧可能出好几片）：折法在 `dialect.ts` 的 `acpFrameUpdatesOf`
 * （两条消息变体的正文摆法、整消息上那几格工具调用、`state_update` 那两格），那里写着为什么、
 * 也写着先后。一片也不折的与折算失手的都把手上这一帧原样发出去。
 *
 * 为什么坏帧不上抛：这一处跑在宿主推帧的那条回调上（`forward` 的那一条链里），抛出去只能落在
 * stderr，对端一个字节都收不到 —— 原样那一份至少让读的人看见坏在哪一格。折算失手另记一句 stderr：
 * 那说明这一层的折算有一档认漏了，而帧本身没坏。
 */
async function translated(
  frame: unknown,
  bytesOf: AssetBytesOf,
): Promise<UpdateSessionNotification[]> {
  const update = updateIn(frame);
  if (update === undefined) return [frame as UpdateSessionNotification];
  let folded: AcpUpdate[] | undefined;
  try {
    folded = await acpFrameUpdatesOf(update, bytesOf);
  } catch (cause) {
    writeStderr(`acp: cannot translate an update: ${describe(cause)}`);
    return [frame as UpdateSessionNotification];
  }
  // `undefined` 是「这一帧不折」：原样发出去。空数组是「折过了，而这一片不发」：一片也没有
  if (folded === undefined) return [frame as UpdateSessionNotification];
  // `{ sessionId, update }` 外层整份留着：`sessionId` 是这一条通知落在哪一段上，别的格是扩展位
  const carrier = frame as Record<string, unknown>;
  return folded.map((one) => ({ ...carrier, update: one }) as unknown as UpdateSessionNotification);
}

/**
 * `session/new` 与 `session/resume` 上那两格：客户端给的 MCP 服务器、额外工作区根。
 *
 * 两格都是「接了却不看」的那种假支持：这一台宿主一条 MCP 服务器都不接（`newSession` 与 `resume`
 * 共用这一句），而一段会话只属于一个项目目录、没有多根 —— 不看就接下来，客户端会以为服务器连上了、
 * 根目录加上了（`Dev` 那一侧的界面会照着它画），而实际上一件也没发生。两处同一句话，不另写第二份。
 */
function refuseUnsupportedInputs(
  params: {
    readonly mcpServers?: readonly unknown[] | null;
    readonly additionalDirectories?: readonly unknown[] | null;
  },
  what: "create" | "resume",
): void {
  const servers = params.mcpServers ?? [];
  if (servers.length > 0) {
    throw invalidParams(
      `Cannot ${what} a session: this host connects to no MCP servers, it cannot take the ${servers.length} it was given`,
    );
  }
  const dirs = params.additionalDirectories ?? [];
  if (dirs.length > 0) {
    throw invalidParams(
      `Cannot ${what} a session: this host has no extra workspace roots, a session belongs to the one directory it was made in (it was given ${dirs.length} additionalDirectories)`,
    );
  }
}

/**
 * `session/new` 与 `session/resume` 上那一格 `systemPrompt` 折成一段正文。
 *
 * 这一层只管**形状**，两件事不在这一层：那一台模型收不收得下（模型的**面**）、这一段历史里是不是
 * 已经有同样正文的一条 —— 两条判据都在宿主（`Sessions.create` / `Sessions.ensureSystemPrompt`），
 * 在这里再比一遍就是同一件事的第二种说法。
 *
 * 形状收这两样：`mode` 是 `append`（`initialize` 只广告了它，协议说没广告的模式 MUST 报错 ——
 * `override` 与不认得的那几个都不当 append 收）；块是 `text`（我们只广告了 text）。多个 text 块
 * 怎么拼不另写一份：交给 `promptText` 那一段折法（相邻的 text 直接相连，整句全文字时就是那一句话）。
 */
async function systemPromptTextOf(
  systemPrompt: unknown,
  what: "create" | "resume",
): Promise<string | undefined> {
  if (systemPrompt === undefined || systemPrompt === null) return undefined;
  if (typeof systemPrompt !== "object" || Array.isArray(systemPrompt)) {
    throw invalidParams(`Cannot ${what} a session: systemPrompt has to be an object`);
  }
  const { mode, content } = systemPrompt as { mode?: unknown; content?: unknown };
  if (mode !== "append") {
    throw invalidParams(
      `Cannot ${what} a session: this agent takes systemPrompt in "append" mode only, not ${JSON.stringify(mode)}`,
    );
  }
  if (!Array.isArray(content) || content.length === 0) {
    throw invalidParams(
      `Cannot ${what} a session: systemPrompt.content is empty — it needs at least one text block`,
    );
  }
  for (const block of content) {
    const type =
      typeof block === "object" && block !== null ? (block as { type?: unknown }).type : undefined;
    if (type !== "text") {
      throw invalidParams(
        `Cannot ${what} a session: this agent takes text blocks in systemPrompt.content only, not ${JSON.stringify(type)}`,
      );
    }
  }
  const folded = await promptText(content, () => {
    // 上面那个循环已经认过每一个块：走到这里就是那一道漏了一档，仍旧是这一份入参不成立
    throw invalidParams(
      `Cannot ${what} a session: this agent takes text blocks in systemPrompt.content only`,
    );
  });
  // 全是 text 块的那一支折出来一定是一句话（`promptText` 末尾那两叉）；数组那一支在这里走不到
  if (typeof folded !== "string") {
    throw invalidParams(
      `Cannot ${what} a session: systemPrompt.content did not fold into a single text`,
    );
  }
  return folded;
}

function updateIn(frame: unknown): unknown {
  if (typeof frame !== "object" || frame === null) return undefined;
  return (frame as Record<string, unknown>)["update"];
}

/**
 * 订阅当场就收场了（`attach` 里那一次上抛）：这一段在宿主那一侧已经不在了，或者连宿主都没了。
 *
 * 一律按内部错误过线（`failures.ts` 那一档），句子照旧是成品句，宿主那一句原样接在后面。不把宿主的
 * `not-found` 直接放过去：那一档带着 `sessionId`、说的是「这一段不在了」，对端收到会去把这一段从
 * 界面上删掉 —— 而这里是「刚建出来的一段没能接上」，要修的是这一层，不是那一段。也没有新码。
 */
function attachFailure(sessionId: string, outcome: HostStreamEnd | undefined): unknown {
  const why = outcome?.kind === "lost" ? describe(outcome.cause) : "它在交出任何一片之前就关了";
  return new Error(`接不上会话「${sessionId}」的更新流：${why}`);
}

/**
 * 那条失败过线是什么：句子用我们的成品句原样放上去，码按分类一一对上（表在 `failures.ts`）。
 * 已经是 `RequestError` 的（入参、能力那几条）原样交回去，别把码换掉。
 *
 * 两种形状都认：`HostFailure`（过线折过一次的，ws 那一路）与 `HostError`（宿主抛的原物，进程内
 * 那一趟直接拿到它 —— 四格同名同义，折一次只是把同一件事换个名字）。
 */
function failureOf(cause: unknown, params: unknown): RequestError {
  if (cause instanceof RequestError) return cause;
  const host = hostFailureIn(cause);
  if (host === undefined) {
    return failureOfCategory("internal", describe(cause), undefined);
  }
  const sessionId = sessionIdIn(params) ?? sessionIdIn(host.details);
  return failureOfCategory(host.category, host.message, sessionId);
}

function hostFailureIn(
  cause: unknown,
): { category: string | undefined; message: string; details: unknown } | undefined {
  if (cause instanceof HostFailure) {
    return { category: cause.category, message: cause.message, details: cause.details };
  }
  if (cause instanceof HostError) {
    return { category: cause.category, message: cause.message, details: cause.details };
  }
  return undefined;
}

function sessionIdIn(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const sessionId = (value as Record<string, unknown>)["sessionId"];
  return typeof sessionId === "string" && sessionId !== "" ? sessionId : undefined;
}

function describe(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/** ACP 这一侧不持根：去处就是 sdk 那一份默认实现（`stderrLog`） */
function writeStderr(line: string): void {
  stderrLog.warn(line);
}
