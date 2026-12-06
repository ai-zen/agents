import { promises as fs } from "node:fs";
import { dirname, join, resolve as resolvePath } from "node:path";
import { AgentError, AgentNS, Message } from "@ai-zen/agents-core";
import type OpenAI from "openai";
import type { ChatParams } from "@ai-zen/agents-core";
import { SILENT_LOG, type LogSink } from "../shared/logger.js";
import { readSkill } from "../scope/plugins/skills/discover.js";
import { FALLBACK_HANDOFF_TEMPLATE, HANDOFF_SKILL_ID } from "../config/factory-skills.js";
import { completeOnce } from "./completeOnce.js";
import { HandoffGuardPlugin, HANDOFF_SOURCE_LABEL } from "./HandoffGuardPlugin.js";
import type { SelfHandoffOutcome, SelfHandoffWatch } from "./HandoffGuardPlugin.js";
import { WRITE_TOOL_NAME } from "../scope/plugins/builtin/WriteTool.js";
import type { SdkAgent } from "./SdkAgent.js";

/**
 * 交接文档的执行者。
 *
 * - `self`（默认）：原 agent 停下手里的工作，在自己的会话里写文档。上下文完整，可以用工具
 *   核实真实状态，产出质量最好；代价是多 1~2 次全量输入。
 * - `summary`：单独发起一次模型调用，把序列化后的历史摘要成交接文档。这次调用没有工具，
 *   也看不到原会话的上下文，所以成本低、结果稳定，但保真度低，只在调用方明确要求时使用。
 *
 * 两种执行者之间不会自动切换：申请哪一种就用哪一种，写不出来就报失败。改用另一种接着写，
 * 会把一次失败的交接显示成成功。
 */
export type HandoffMode = "self" | "summary";

/**
 * 换记忆之后旧消息的处置方式。
 *
 * - `omit`（默认）：旧消息标注 `omit: true` 后留在 `agent.messages` 里，仍可查看，不再发给
 *   模型；模板消息不标注。
 * - `prune`：从 `agent.messages` 里删除旧消息，只保留 `definition.messages`（系统提示等模板）。
 *
 * 两种方式得到的记忆结构相同：模板加交接断点（`role: system` + `hidden`，正文只带路径）。
 * 采用哪一种由宿主的存储方式决定：宿主把旧记忆整段挂成另一段存档会话，所以那条路径使用 `prune`。
 */
export type MigrationStrategy = "omit" | "prune";

/**
 * 交接完成后「去读文档」这条指令的来源标签。
 *
 * 它与 {@link HANDOFF_SOURCE_LABEL}（交接指令的标签）分开使用：守卫按后者识别「这一批带着
 * 交接指令」，并据此关闭输出开关；而这条指令在记忆换完之后才投递。两者共用一个标签，
 * 会让守卫在错误的时机生效。
 */
export const HANDOFF_RESUME_SOURCE_LABEL = "handoff-resume";

/**
 * 交接被调用方取消（`AbortSignal` 触发）。
 *
 * 单独定义成一个类型而不复用 `Error`，原因有两个：
 *   - 调用方需要区分「用户按了 Ctrl+C」和「交接确实失败」：前者静默收尾并提示「已取消」，
 *     后者才报错；
 *   - 取消不做降级：`self` 被取消后不重试 `summary`。把「用户中止」当成「模型没写出文档」，
 *     会多消耗一次全量输入。
 */
export class HandoffAbortedError extends Error {
  constructor() {
    super("Handoff cancelled");
    this.name = "HandoffAbortedError";
  }
}

/**
 * 判断错误是否由取消引起。
 *
 * 两种情况都算：
 *   - 调用方传了 `signal` 且已经 `aborted`（`agent.abort()` 就属于这种情况：它不抛错，
 *     core 层把消息标记为 Aborted 后正常返回）；
 *   - OpenAI SDK 在请求被 abort 时抛出的 `APIUserAbortError`（`name` 为 `AbortError`）。
 */
function isAbortError(err: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  const name = (err as { name?: string } | null)?.name;
  return name === "AbortError" || name === "APIUserAbortError";
}

/**
 * 让 `Promise` 与取消信号同时等待，取先有结果的一方：信号触发时，用给定的值作为结果。
 *
 * 调用方必须执行返回的 `stop()` 撤销监听：传进来的 signal 可能比这一趟活得更久。没有信号时
 * `raced` 永远不会结束，`Promise.race` 的结果就等于另一个 `Promise` 的结果。
 */
function abortRace<T>(
  signal: AbortSignal | undefined,
  whenAborted: T,
): { raced: Promise<T>; stop: () => void } {
  let stop = () => undefined as void;
  const raced = new Promise<T>((resolve) => {
    if (!signal) return;
    const onAbort = () => resolve(whenAborted);
    signal.addEventListener("abort", onAbort, { once: true });
    stop = () => signal.removeEventListener("abort", onAbort);
  });
  return { raced, stop };
}

/**
 * 一次交接的上下文，贯穿交接前、写文档、交接后三个阶段，供钩子与调用方使用。
 */
export interface HandoffContext {
  /** 当前会话的 agent（本次交接只在它的会话里追加指令，不切换会话） */
  agent: SdkAgent;
  mode: HandoffMode;
  handoffPath: string;
  /** 交接文档正文：只有 `summary` 模式会由模型返回；`self` 模式不读这个文件，此处为 `undefined` */
  handoffDoc?: string;
  model: string;
  /** 自动迁移时由插件提供；手动触发可省略 */
  promptTokens?: number;
  /** 自动迁移时由插件提供；手动触发可省略 */
  handoffTokens?: number;
  messageCountBefore: number;
  /** 序列化后的历史（只有 `summary` 模式会填充；`self` 模式为空串） */
  historyText: string;
}

export interface HandoffServiceOptions {
  /**
   * 交接文档目录。默认按进程 cwd 推导为 `<cwd>/.ai-zen/handoffs`；多工作区场景显式传入。
   */
  handoffDir?: string;
  /** 默认执行者，默认 `self`（可被 `handoff()` / `migrate()` 的参数覆盖） */
  mode?: HandoffMode;
  /** 换记忆之后的旧历史怎么处置，默认 `omit`（可被 `migrate()` 的参数覆盖） */
  strategy?: MigrationStrategy;
  /** 查找 `handoff` Skill 的目录列表，按优先级从高到低排列；为空时直接使用内置的备用模板 */
  skillDirs?: string[];
  /** `summary` 模式所用的客户端（可选；未传时使用 agent 自身的客户端） */
  client?: OpenAI;
  /** `summary` 模式所用模型名（可选；未传则用 agent 的模型 id） */
  wireName?: string;
  /** `summary` 模式所用模型参数（可选；未传则用 agent 的生效参数） */
  params?: ChatParams;
  /**
   * 交接文档的最小字节数，默认 400：写出来的文件小于这个字节数，视为没写出来。
   *
   * 只检查文件大小，不读内容：判断是否写出来，并不需要读文档内容。
   */
  minHandoffBytes?: number;
  /** 交接回合开始前触发（此时 `agent.messages` 仍是完整的旧历史）。钩子抛错会让这次交接失败 */
  onBeforeHandoff?: (ctx: HandoffContext) => void | Promise<void>;
  /**
   * 交接文档写好后触发（此时记忆尚未替换：记忆由 `migrate()` 计算，由 {@link commitMemory} 写入
   * `agent.messages`）。钩子抛错会让这次交接失败。
   */
  onHandoff?: (ctx: HandoffContext) => void | Promise<void>;
  /**
   * 记忆替换完成后触发（在 `migrate()` 的最后一步：此时记忆已经生效，无论是 SDK 自己写入的还是
   * 调用方落库的，这里不区分）。`handoff()` 不叫它：那条路径不替换记忆。钩子抛错会让这次交接失败。
   */
  onMigrated?: (ctx: HandoffContext) => void | Promise<void>;
  /**
   * 记忆落库的回调：`migrate()` 把算好的记忆交给它，由调用方写入存储。
   *
   * 它不改变记忆的内容：哪些旧消息保留、哪些标注 `omit`、断点消息的形状（`role: system` +
   * `hidden`，正文只带路径）、文档长度是否达标（不到 `minHandoffBytes` 视为没写出来，在
   * `runSelfHandoff` 里判断），都在 SDK 里算完。它只决定这份记忆写到哪里：
   *   - 不传入：SDK 自己把它写回 `agent.messages`，外部使用者走这条路径；
   *   - 传入：SDK 不修改 `agent.messages`，由调用方写入数据库或内存，宿主走这条路径。
   */
  commitMemory?: (commit: MemoryCommit) => void | Promise<void>;
  /** 可注入的日志输出（可选）：不传时不记录日志 */
  logger?: LogSink;
}

/** 交给 {@link HandoffServiceOptions.commitMemory} 的那一份记忆 */
export interface MemoryCommit {
  /** 替换之后生效的记忆（开头的系统提示原样保留，末尾一条交接断点） */
  memory: AgentNS.Message[];
  handoffPath: string;
  /** 本次实际使用的执行者（等于调用方申请的那一个：写不出来就报失败，不更换执行者） */
  mode: HandoffMode;
}

/** `handoff()` 参数 */
export interface HandoffParams {
  agent: SdkAgent;
  /** 本次执行者（覆盖构造时的默认值） */
  mode?: HandoffMode;
  /** 当前 prompt token 用量（可选，仅透传给钩子） */
  promptTokens?: number;
  /** 上下文阈值（可选，仅透传给钩子） */
  handoffTokens?: number;
  /**
   * 取消信号（可选）。触发后交接立即停止，不做降级，抛出 {@link HandoffAbortedError}。
   *
   * 服务自身不保存取消句柄，取消只认调用方传进来的这个信号：
   *   - `summary`：信号作为 `chat.completions.create` 的 RequestOptions 传下去，
   *     请求会被真正中断；
   *   - `self`：指令是投进 agent 队列的，无法直接中断，所以每经过一个阶段主动检查一次。
   */
  signal?: AbortSignal;
}

/** `migrate()` 参数：`handoff()` 的参数加上本次采用哪种策略 */
export interface MigrateParams extends HandoffParams {
  /** 本次替换记忆采用的策略（覆盖构造时的默认值） */
  strategy?: MigrationStrategy;
}

/** 一次交接的三种事实：开始、完成、失败。只发给订阅者，交接流程本身不读这些事实 */
export type HandoffFact =
  | { type: "start"; mode: HandoffMode }
  | { type: "finished"; mode: HandoffMode }
  | { type: "failed"; mode: HandoffMode; error: Error };

/**
 * 任务交接服务。
 *
 * 职责分两部分：`handoff()` 只产出交接文档（停工、写文档，写不出来就报失败），不改动会话；
 * `migrate()` 随后算出替换之后的记忆内容，并交给调用方落库。落库本身（把旧历史挂成存档会话、
 * 写回会话行）在宿主那侧完成，因为它是一个数据库事务，而 SDK 不接触数据库。
 *
 * 交接模板只有一个来源：`handoff` Skill 的 `SKILL.md`。代码只负责读取正文、注入参数，
 * 读不到时使用内置的备用模板，不另外维护一份章节清单。
 *
 * ## `handingOff` 表示本服务正在执行交接，不表示这段会话在交接
 *
 * 「这段会话正在交接」这一事实由宿主持有（`ChatRunner.beginHandoff` / `endHandoff` 决定这段
 * 会话的消息是否落库、对外报告哪个状态）。SDK 不认识会话这个概念，因此不维护这份状态。
 * `handingOff` 只回答一个问题：本服务是否已经在执行一次交接。它用于防重入，并让
 * `AutoMigratePlugin` 在交接期间跳过触发。这种重入确实会发生：自交接是往同一个 agent 里再投
 * 一条指令（`push`），这一批跑完后 agent 照样回到空闲；如果 `AutoMigratePlugin` 不跳过，就会出现
 * 「交接触发自动交接、自动交接再触发交接」的无限递归。上下文上限检查
 * （`ContextGuardPlugin`）不受此影响，在交接回合中依然生效。
 *
 * ## 取消只认调用方传进来的 `signal`
 *
 * 服务自身不保存取消句柄：谁启动这次交接，谁手里的 `signal` 就是它的取消入口。交接被取消后
 * 回到交接前的状态，见 {@link HandoffService.restoreBeforeHandoff}。
 */
export class HandoffService {
  private readonly handoffDirPath: string;
  private readonly defaultMode: HandoffMode;
  private readonly defaultStrategy: MigrationStrategy;
  private readonly minHandoffBytes: number;
  private readonly skillDirs: string[];
  private readonly client?: OpenAI;
  private readonly wireName?: string;
  private readonly params?: ChatParams;
  private readonly onBeforeHandoff?: HandoffServiceOptions["onBeforeHandoff"];
  private readonly onHandoff?: HandoffServiceOptions["onHandoff"];
  private readonly onMigrated?: HandoffServiceOptions["onMigrated"];
  private readonly commitMemory?: HandoffServiceOptions["commitMemory"];
  private readonly logger: LogSink;

  /**
   * 本服务是否正在执行一次交接（用于防重入，`AutoMigratePlugin` 据此跳过触发）。
   *
   * 它不表示「这段会话正在交接」，后者由宿主持有，见类注释。
   */
  private _handingOff = false;
  /** 交接回合的工具守卫（复用实例，通过 arm/disarm 开关，避免插件数组无限增长） */
  private guard?: HandoffGuardPlugin;
  /** 已经注册过守卫的 agent（每个 agent 只注册一次） */
  private readonly guardedAgents = new WeakSet<object>();
  /**
   * 交接事实的订阅者。这些事实只发给订阅者，不参与任何判断：交接流程不读取它们，
   * 用法与运行时中的 `listeners` 相同。
   */
  private readonly listeners = new Set<(fact: HandoffFact) => void>();

  constructor(options: HandoffServiceOptions = {}) {
    const {
      handoffDir,
      mode,
      strategy,
      minHandoffBytes,
      skillDirs,
      client,
      wireName,
      params,
      onBeforeHandoff,
      onHandoff,
      onMigrated,
      commitMemory,
      logger,
    } = options;

    this.handoffDirPath = resolvePath(handoffDir ?? join(process.cwd(), ".ai-zen", "handoffs"));
    this.defaultMode = mode ?? "self";
    this.defaultStrategy = strategy ?? "omit";
    // 400 字节是产品约定的阈值，这一层不再另定一个数值
    this.minHandoffBytes = minHandoffBytes ?? 400;
    this.skillDirs = skillDirs ?? [];
    this.client = client;
    this.wireName = wireName;
    this.params = params;
    this.onBeforeHandoff = onBeforeHandoff;
    this.onHandoff = onHandoff;
    this.onMigrated = onMigrated;
    this.commitMemory = commitMemory;
    this.logger = logger ?? SILENT_LOG;
  }

  /** 本服务是否正在执行一次交接（`AutoMigratePlugin` 据此跳过触发，避免递归） */
  get handingOff(): boolean {
    return this._handingOff;
  }

  /**
   * 订阅交接事实，返回退订函数（可以重复调用）。
   *
   * 事实共三种，见 {@link HandoffFact}：开始、完成、失败（失败带错误）。发送点只有一处，
   * 即 {@link HandoffService.withHandingOff}：`handoff()` 与 `migrate()` 都经过这层包装，
   * 「正在交接」也正是在那里被置位的。两边各发一遍会把同一趟交接报告两次。
   *
   * 这些事实挂在 `HandoffService` 上，而不是挂到内核的事件表上：交接是本层的概念，
   * 内核不认识它，把它放进内核的事件表，等于让内核认识一个它从不参与的概念。
   *
   * 订阅者抛错不影响交接本身：事实只发给订阅者，而写库、推送这些操作都可能在那里抛错。
   * 隔离放在 {@link HandoffService.emit} 的循环里：一个订阅者抛错只记一句日志，
   * 这次交接该跑完照常跑完，该报的 `finished` / `failed` 照常报。
   *
   * 订阅晚的一方拿不到已经发生过的事实：事实只报告变化，「此刻是否在交接」由 `handingOff`
   * 快照回答，两者合起来才能说清当前状态和到达当前状态的过程。
   */
  observe(listener: (fact: HandoffFact) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * 交接文件名：`<YYYYMMDD-HHmmss>.md`，使用本地时间，便于人工归档。
   *
   * 时间戳只精确到秒：同一秒内发起两次交接会产生同名文件。这里不做去重：同一时刻并发交接
   * 本就应该由调用方避免，加随机后缀只会让文件名更难辨认。
   */
  static createHandoffFileName(date: Date = new Date()): string {
    const p = (n: number) => String(n).padStart(2, "0");
    const stamp =
      `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}` +
      `-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`;
    return `${stamp}.md`;
  }

  /**
   * 拼装本次交接的指令：`[Skill 正文] + [本次交接参数]`。
   *
   * Skill 正文里不使用占位符（本体系没有模板变量引擎），参数由代码拼在正文后面。
   * 这样 Skill 只讲「怎么写」，代码只讲「写到哪里、有哪些能力」。
   */
  static createHandoffInstruction(params: {
    skillContent: string;
    handoffPath: string;
    /** 执行者是否具备工具能力（`summary` 模式为 false） */
    toolsAvailable: boolean;
  }): string {
    const { skillContent, handoffPath, toolsAvailable } = params;
    const tail = toolsAvailable
      ? [
          "Start writing now: use the write tool to put the complete document at the path given above (use the path exactly as given, do not rename it and do not move it to another directory).",
          "After writing, read it back once with the read tool to confirm it is complete, then reply with a single confirmation of no more than 40 words, **do not restate the document content**.",
        ]
      : [
          "Output the complete document body directly: no explanations, do not wrap it in a code block, the caller will persist it to disk itself.",
        ];

    return [
      "You are now to write a task handoff document for this session. The following handoff rules are mandatory.",
      "",
      "---",
      "",
      skillContent.trim(),
      "",
      "---",
      "",
      "## Handoff parameters",
      `- Handoff document absolute path: ${handoffPath}`,
      `- Tools available: ${
        toolsAvailable
          ? "yes (read / exec, etc., use them to verify the actual state)"
          : "no (you cannot inspect the disk, so for any state information always write '⚠️ Unverified', never speculate)"
      }`,
      "",
      ...tail,
    ].join("\n");
  }

  /**
   * 交接完成后，投给接手方的「去读文档」指令。
   *
   * 断点消息（{@link createPostMessages}）里只有路径，没有正文，需要细节的一方自己去读。
   * 因此必须有一条指令明确要求模型去读：否则上下文里只有一条路径，模型看得见它，
   * 却没有理由打开它。
   *
   * 投递时机：{@link migrate} 写完记忆之后投进队列，`source.kind` 为 `system`，标签见
   * {@link HANDOFF_RESUME_SOURCE_LABEL}。投递不会打断任何操作，因为此时上一任 agent 已经把工作交完了。
   */
  static createResumeInstruction(handoffPath: string): string {
    return [
      "The handoff is complete: this session's memory was replaced, and the previous memory is now a separate archived session.",
      `Read the handoff document at ${handoffPath} with the read tool before doing anything else.`,
      "Then continue the work from where it left off. Do not restate the document; reply with a short statement of what you are picking up and what you will do next.",
    ].join("\n");
  }

  /**
   * 交接断点消息：替换记忆之后，接手方看到的那一条。
   *
   * 结构固定：`role: system` + `hidden`（不展示给用户，但照常进入上下文），正文只带文档路径。
   * 不带正文，是因为内联会让之后每次请求都携带全文，需要细节的一方自己去读。
   *
   * 只有这一处构造它：外部使用者用 SDK 时发的是这一条，宿主落库时落的也是这一条。
   */
  static createPostMessages(handoffPath: string): AgentNS.Message[] {
    return [
      new Message({
        role: AgentNS.Role.System,
        content: handoffPath,
        status: AgentNS.MessageStatus.Completed,
        hidden: true,
      }),
    ];
  }

  /** 把消息序列化为 `[role]: content` 文本（只有 `summary` 模式使用） */
  static serializeMessages(messages: AgentNS.Message[]): string {
    return messages
      .map((m) => {
        const role = m.role ?? "unknown";
        const content = typeof m.content === "string" ? m.content : JSON.stringify(m.content);
        return `[${role}]: ${content}`;
      })
      .join("\n\n");
  }

  /**
   * 只产出交接文档，不改动会话（`/handoff`）。
   *
   * 不清理历史：交接回合（指令、工具调用、回执）会留在 `agent.messages` 里，用户可以继续让
   * agent 打磨这份文档（重写同一个路径即可）。被取消时相反：整个交接回合从 `agent.messages`
   * 里截掉，本次新建的文档也删掉。
   */
  async handoff(params: HandoffParams): Promise<HandoffContext> {
    return this.withHandingOff(this.modeOf(params), () => this.runHandoff(params));
  }

  /**
   * 交接并替换记忆（宿主的交接收口、自动交接、`/migrate`）。
   *
   * 这个方法的重点在第二步：
   *   1. 先按 {@link handoff} 写出文档（写不出来就抛错，不换执行者）；
   *   2. 再算出替换之后的记忆内容（{@link planMemory}），交给调用方落库。
   *
   * 记忆内容只在这里计算一次：哪些旧消息保留（`omit` / `prune`）、断点消息的结构
   * （`role: system` + `hidden`，正文只带路径）、文档长度是否达标（不到 `minHandoffBytes` 视为
   * 没写出来，在 `runSelfHandoff` 里判断）。外部使用者用 SDK 时拿到的也是这一份，宿主不另写一遍。
   *
   * 替换后的记忆由「模板（系统提示）+ 断点消息」两部分组成，不包含 cwd 消息：目录随时可以用
   * `cwd` 工具查询，不必往新记忆里再写一条（cwd 消息只在创建会话时写一次）。
   *
   * 写入位置取决于是否传入了 {@link HandoffServiceOptions.commitMemory}：
   *   - 未传入：SDK 用 `splice` 原地替换 `agent.messages` 的内容（外部使用者的路径）。
   *     不换数组引用，因为数组已经交给调用方，换引用会让持有旧数组的一方看到另一份记忆；
   *   - 已传入：SDK 不修改 `agent.messages`，整份交给回调，由调用方写入数据库或内存。
   *     回调不改变记忆内容，只决定它写到哪里。
   *
   * 记忆写入之后才调 `onMigrated`（此时 `agent.messages` 已是替换后的内容）。
   */
  async migrate(params: MigrateParams): Promise<HandoffContext> {
    return this.withHandingOff(this.modeOf(params), async () => {
      // 拿到 ctx 说明已提交：文档已写好并通过校验，此后的取消不再生效（见 `runHandoff`）
      const ctx = await this.runHandoff(params);
      const memory = this.planMemory(
        ctx.agent,
        ctx.handoffPath,
        params.strategy ?? this.defaultStrategy,
      );

      if (this.commitMemory) {
        // 宿主路径：SDK 不改动 `agent.messages`，写库和写内存都由调用方完成
        await this.commitMemory({ memory, handoffPath: ctx.handoffPath, mode: ctx.mode });
      } else {
        // 外部使用者路径：原地替换，已经交给调用方的数组不换引用
        ctx.agent.messages.splice(0, ctx.agent.messages.length, ...memory);
      }

      // 记忆写完才能让接手方去读文档：提前投递，它读到的还是要被替换的旧记忆
      this.pushResumeInstruction(ctx.agent, ctx.handoffPath);

      // 记忆已写入，之后才触发 onMigrated
      await this.onMigrated?.(ctx);
      return ctx;
    });
  }

  /**
   * 计算替换之后的记忆内容，全仓只在这一处计算。
   *
   * 开头是模板（`definition.messages`：系统提示那几条，它们不属于旧记忆，替换后仍需保留），
   * 末尾是交接断点（{@link createPostMessages}），只一条。中间部分取决于策略：
   *   - `prune`：一条不留，旧记忆整段删除；
   *   - `omit`：原样保留但标注 `omit: true`（不再发给模型，仍可查看），模板那几条不标注。
   *
   * 两条路径都不修改原消息对象：`omit` 路径创建的是拷贝，同一个消息对象被两处引用，
   * 会导致同一份事实出现两个版本。
   *
   * `definition` 可能没有 `messages`（手写定义或测试替身），此时按空模板处理，让报错落在
   * 「模型缺少配置」上，而不是一个原生 `TypeError`。
   */
  private planMemory(
    agent: SdkAgent,
    handoffPath: string,
    strategy: MigrationStrategy,
  ): AgentNS.Message[] {
    const templateMessages = agent.definition?.messages ?? [];
    // 末尾只有一条：交接断点（标出旧记忆到此为止）
    const tail = HandoffService.createPostMessages(handoffPath);

    if (strategy === "prune") return [...templateMessages, ...tail];

    // `omit`：模板消息原样保留（数量取模板与历史的较小值，避免模板比历史还长），其余标注 omit
    const preserveCount = Math.min(templateMessages.length, agent.messages.length);
    return [
      ...agent.messages.map((message, index) =>
        index >= preserveCount ? { ...message, omit: true } : message,
      ),
      ...tail,
    ];
  }

  /**
   * 串行化与防重入：本服务同一时刻只执行一次交接。
   *
   * 只保证「本服务没有并发执行」，不表示「这段会话在交接」（那份状态在宿主那里），因此不需要
   * 跨实例的锁，也不保存取消句柄：取消只认调用方传进来的 `signal`。
   *
   * 交接的三种事实也在这里发出（{@link HandoffFact}）：`handoff()` 与 `migrate()` 都经过这里，
   * 而「正在交接」正是在这里置位的，两边各发一遍会把同一趟交接报告两次。
   */
  private async withHandingOff<T>(mode: HandoffMode, fn: () => Promise<T>): Promise<T> {
    if (this._handingOff)
      throw new Error("A handoff is already in progress, wait for it to finish");
    this._handingOff = true;

    try {
      this.emit({ type: "start", mode });

      let result: T;
      try {
        result = await fn();
      } catch (thrown) {
        // 失败：统一把错误转换成 `Error`（与内核 `observerFailed` 的处理一致），拿到事实的一方
        // 不需要再判断拿到的是 Error 还是字符串
        this.emit({
          type: "failed",
          mode,
          error: thrown instanceof Error ? thrown : new Error(String(thrown)),
        });
        throw thrown;
      }

      // 成功：只在闭包正常返回时发出。订阅者报告这一事实时抛错，不会把这次交接当成失败
      this.emit({ type: "finished", mode });
      return result;
    } finally {
      this._handingOff = false;
    }
  }

  /** 本次使用哪个执行者：申请的那一个，未申请则用构造时的默认值（`runHandoff` 与事实那一侧共用） */
  private modeOf(params: HandoffParams): HandoffMode {
    return params.mode ?? this.defaultMode;
  }

  /**
   * 把一条事实交给每个订阅者，这是唯一的循环：逐个调用并捕获异常，一个订阅者抛错只记一句日志，
   * 然后继续交给下一个。订阅者出错不会中断交接。
   */
  private emit(fact: HandoffFact): void {
    for (const listener of this.listeners) {
      try {
        listener(fact);
      } catch (error) {
        this.logger.warn(`[handoff] a listener of "${fact.type}" threw; ignored`, error);
      }
    }
  }

  /** 取消检查点：每经过一个阶段确认一次，避免取消之后继续执行后续阶段 */
  private throwIfAborted(signal?: AbortSignal): void {
    if (signal?.aborted) throw new HandoffAbortedError();
  }

  private async fileExists(path: string): Promise<boolean> {
    try {
      await fs.access(path);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * 取消后删除未写完的文档。
   *
   * 只删除本次新建的文件：交接文件名包含时间戳，正常不会与已有文件重名，但调用方也可以把
   * `handoffDir` 指向人工维护的目录，那种情况下不能删别人的文件。
   * 留下半成品后果更严重：下一次接手方会把不完整的内容当成真实交接读进去。
   */
  private async discardPartialFile(path: string, existedBefore: boolean): Promise<void> {
    if (existedBefore) return;
    try {
      await fs.unlink(path);
    } catch {
      /* 文件本来就没写出来：忽略 */
    }
  }

  /**
   * 执行一次交接，取消时由这个方法统一回退。
   *
   * 回退逻辑只写在这一处：取消可能发生在任何一个阶段（`self` 回合后的主动检查、`summary` 请求
   * 被 abort、前置的 `readSkillContent`），分散到各自的 catch 里会漏掉「文档已写盘但还没提交」
   * 这种中间状态。这里一次取全三件事：交接前的消息条数、文档路径、以及文档原本是否存在。
   *
   * 取消有两种形态，都要识别：{@link HandoffAbortedError}（主动检查发现）与底层 abort 错误
   * （OpenAI 的 `APIUserAbortError`）。调用方只需要识别前者。
   *
   * 这个方法不打开输出开关：打开开关的时机是「记忆替换完成」，而替换记忆在宿主那侧完成
   * （这里只产出一份文档）。SDK 拿到写文档结果时记忆还没有替换，此时打开开关会让这期间到来
   * 的消息写进即将被替换的旧记忆。开关由宿主在交接收口打开。
   */
  private async runHandoff(params: HandoffParams): Promise<HandoffContext> {
    const { agent, promptTokens, handoffTokens, signal } = params;
    const mode = this.modeOf(params);
    const handoffPath = join(this.handoffDirPath, HandoffService.createHandoffFileName(new Date()));
    const model = this.wireName ?? agent.model.id;
    const messageCountBefore = agent.messages.length;
    const existedBefore = await this.fileExists(handoffPath);

    try {
      const beforeCtx: HandoffContext = {
        agent,
        mode,
        handoffPath,
        model,
        promptTokens,
        handoffTokens,
        messageCountBefore,
        historyText: "",
      };
      await this.onBeforeHandoff?.(beforeCtx);
      this.throwIfAborted(signal);

      // 这里不更换执行者：换一个接着写，会让一次失败的交接显示成成功，用户会以为手里那份文档是
      // 原会话自己写的。写不出来就抛错，由调用方打开开关、退出交接状态并报告失败。
      let handoffDoc: string | undefined;
      let historyText = "";

      if (mode === "self") {
        this.assertSelfHandoffAvailable(agent);
        await this.runSelfHandoff(agent, handoffPath, signal);
      }

      if (mode === "summary") {
        // 这个模式不投递指令、不进队列，没有别处替它关闭开关，因此在生成摘要之前自行关闭
        if (!agent.isInboxOutputPaused) agent.pauseInboxOutput();
        historyText = HandoffService.serializeMessages(agent.messages.filter((m) => !m.omit));
        handoffDoc = await this.generateSummary(agent, historyText, handoffPath, signal);
        await this.writeHandoffFile(handoffPath, handoffDoc);
      }

      // 最后一个取消检查点：两步都跑完，只要期间被取消仍不算成功。跨过这一步即视为已提交，
      // 之后的 `onHandoff` 钩子（宿主在那一步替换记忆）不再响应取消
      this.throwIfAborted(signal);

      const ctx: HandoffContext = {
        agent,
        mode,
        handoffPath,
        handoffDoc,
        model,
        promptTokens,
        handoffTokens,
        messageCountBefore,
        historyText,
      };

      await this.onHandoff?.(ctx);
      return ctx;
    } catch (err) {
      if (!(err instanceof HandoffAbortedError) && !isAbortError(err, signal)) {
        throw err;
      }
      // 取消：截掉交接回合，删除未写完的文档（开关不在这里打开，见方法注释）
      await this.restoreBeforeHandoff({ agent, messageCountBefore, handoffPath, existedBefore });
      throw new HandoffAbortedError();
    }
  }

  /**
   * 取消后回到交接前的状态：截掉交接回合追加的消息，并删除本次新建的文档。
   *
   * 必须截断消息：`self` 模式的交接回合是「一条几 KB 的 Skill 指令（user 消息）、工具结果、
   * 回执」，留在 `agent.messages` 里既会让用户看到一段无关会话，也会让下一次请求把它当历史
   * 再发一遍。`agent.messages` 是唯一真相源，截回原长度之后，对话记录、历史和用量都随之复位，
   * 不需要第二处补偿。
   */
  private async restoreBeforeHandoff(params: {
    agent: SdkAgent;
    messageCountBefore: number;
    handoffPath: string;
    existedBefore: boolean;
  }): Promise<void> {
    const { agent, messageCountBefore, handoffPath, existedBefore } = params;
    if (agent.messages.length > messageCountBefore) agent.messages.splice(messageCountBefore);
    await this.discardPartialFile(handoffPath, existedBefore);
  }

  /**
   * 检查本次 `self` 交接能否执行：需要 `write` 工具（工具名只由 {@link WRITE_TOOL_NAME}
   * 定义一次），且 agent 是常驻会话。不满足就抛错，不退化成摘要方式。
   * 两种原因分开报告，因为用户能采取的处理不同：给这段会话配一个写工具，或者换一段常驻会话；
   * 而失败通知里只有这一句话可读。
   *
   * 为什么要检查 `lifetime`：自交接靠「往同一个会话里投一条指令」实现，而一次性 agent 开始运行
   * 就关闭接收（第二次 `push` 抛 `closed`），并且跑完即终止，它没有「再问一次」的能力。
   */
  private assertSelfHandoffAvailable(agent: SdkAgent): void {
    if (!agent.tools?.some((tool) => tool.function?.name === WRITE_TOOL_NAME)) {
      throw new Error(
        "Cannot write the handoff document with this session: the agent has no write tool, so it has no way to put the document on disk. No other writer was swapped in — request the standalone summary explicitly if that is what you want.",
      );
    }
    if (agent.lifetime === "one-shot") {
      throw new Error(
        "Cannot write the handoff document with this session: it is a one-shot session, and a one-shot session closes as soon as it starts, so it cannot be asked to write again after it stops. No other writer was swapped in — request the standalone summary explicitly if that is what you want.",
      );
    }
  }

  /**
   * 自交接：让原 agent 停下手里的工作，把文档写到指定路径。
   *
   * 判断成败只看这一回合的工具调用里有没有写入这份文档，事实来自 core 的钩子
   * （{@link HandoffGuardPlugin}）：
   *   - 以交接路径为参数的 `write` 调用返回，即文档写完（`onToolEnd`）；
   *   - 这一批已经结束却没见过这次调用，即没有写出来（`onOuterLoopEnd`）。
   *
   * 不看状态、不等 `idle`、不设计时器：模型可能只回一句「已写好」而一个字没写，
   * 那种情况它连工具都没调，这一批结束就是结论。
   *
   * `arm()` 之后，守卫既限制写操作，也报告上述两个事实（细节见 {@link HandoffGuardPlugin}）：
   * 「只允许写这份文档」与「是否写完」依据的是同一份输入，即工具参数里的路径。
   *
   * 指令只投递一次：没写出来就是没写出来。要投第二次，得先打开输出开关；开关一打开，
   * 这期间用户积压的消息会随这一批一起被取走，而那次执行仍要替换记忆，会造成同样的误伤。
   *
   * 这一回合里报过的错（端点 4xx、超时、core 内部错、插件抛错）只解释「为什么没写出来」，
   * 不作为判断依据：模型先遇到一次错、之后仍然写出文档的，是一次成功的交接，不应因那个错
   * 判为失败。因此结果分四种：
   *
   *   - 写出来了：不再看 `failures`，文档已在磁盘上，之后出现的错与本次交接无关；
   *   - 会话已不存在（`gone`）：抛「会话已不存在」。这条先于「是否写过」，因为已经没有可写的
   *     地方，也不必为一个已终止的会话再跑一次全量输入；
   *   - 没写出来，且这一回合报过错：那个错就是原因，原样抛给调用方；
   *   - 没写出来，且没有任何报错（没调写工具，或只回了一句「已写好」）：抛「没有写出可用的文档」。
   *
   * 方法返回 `void` 或者抛错，不返回布尔值：调用方拿到的 `false` 无法说明原因，等于没有信息；
   * 换一个执行者接着写则更槽，见 {@link runHandoff}。
   *
   * core 不会从 `start()` 抛出这一回合的错误（`Agent.start()` 的注释：一次请求失败就是一次
   * 失败，循环继续等待下一个事件），而是发出 `failed` 事件。因此在回合期间订阅一次，仅用于
   * 在「没写出来」时说明原因。
   *
   * 取消不算失败：用户中断时抛 {@link HandoffAbortedError}，既不重试也不降级。取消后的善后
   * （删文档、截消息）不在这里处理，统一交给 {@link runHandoff} 的 catch。
   */
  private async runSelfHandoff(
    agent: SdkAgent,
    handoffPath: string,
    signal?: AbortSignal,
  ): Promise<void> {
    // 已经暂停接收新工作（用户让它停下）：此时投递只会排在队里，等放行之后自己跑起来，
    // 这次交接没有完成。报「会话不收件」而不是笼统的失败：对应的处理是「让用户放开开关再试」，
    // 而「会话已不存在」对应的处理是「重开这段会话」
    if (agent.isInboxOutputPaused) {
      throw new Error(
        "Cannot write the handoff document with this session: it is not taking new work right now (its output is paused), so an instruction pushed into it would only queue up and start by itself after the resume. No other writer was swapped in.",
      );
    }

    const guard = this.ensureGuard(agent);
    const skillContent = await this.readSkillContent();
    const cwd = (agent as { scope?: { cwd?: string } }).scope?.cwd ?? process.cwd();

    /*
     * 这一回合里 core 报过的错（端点 4xx、超时、core 内部错、插件抛错）。
     * 只在这个范围内监听：订阅与 `guard.arm()` 同时建立，在 `finally` 中取消。
     */
    const failures: Error[] = [];
    const stopWatchingFailures = agent.on("failed", ({ error }) => {
      failures.push(error instanceof Error ? error : new Error(String(error)));
    });

    /*
     * 上下文上限检查（`ContextGuardPlugin`）在交接回合同样生效，不放宽：交接那次请求不做例外，
     * 要避免撞上上限就把阈值配得足够宽。因此这里不改写用量数据，也没有「跳过」的处理要接。
     */
    try {
      const instruction = HandoffService.createHandoffInstruction({
        skillContent,
        handoffPath,
        toolsAvailable: true,
      });

      const watch = guard.arm(handoffPath, cwd);
      const outcome = await this.pushAndWatch(agent, watch, instruction, signal);
      // `agent.abort()` 不抛错，取消要主动看一眼（见方法注释）
      this.throwIfAborted(signal);
      // 被中断（用户叫停了它）：回到交接前，不重试
      if (outcome === "interrupted") throw new HandoffAbortedError();
      // 会话已不存在：没有可写的地方，也不必为一个已终止的会话再跑一次全量输入。
      // 与「没有写出文档」分开报：后者是模型没写成（还能再试），这段会话也照旧可用；
      // 前者是会话本身没了，需要像新开会话那样处理
      if (outcome === "gone") {
        throw new Error(
          "Cannot write the handoff document with this session: the session no longer exists (it was stopped or killed during the round), so there is nothing left to write with. No other writer was swapped in.",
        );
      }
      // 写出来了：本次交接已成功，`failures` 不再参与判断（文档已在磁盘上，之后出现的错与它无关）
      if (outcome === "written") {
        // 等这一批结束：此后这段会话的消息不再增长，要替换的就是定下来的这一份
        await this.waitRoundOver(watch, signal);
        // 文件是否存在、长度是否达标（默认 400 字节）：这一项与断点消息的结构同在 SDK 一处计算，
        if (await this.isHandoffFileReady(handoffPath)) return;
      }
      // 没有写出可用的文档（根本没调写工具 / 只回了一句「已写好」/ 写出来不到阈值）：
      // 这一趟里报过的那个错就是原因，原样上报
      if (failures.length > 0) throw failures[0];
      // 一个错都没报：没有写出可用的文档。不改成摘要方式——那会让一次失败的交接显示成成功
      throw new Error(
        `Cannot write the handoff document with this session: the round produced no usable handoff document (the write tool was never called on the handoff path, or the file is missing or smaller than ${this.minHandoffBytes} bytes). No other writer was swapped in.`,
      );
    } catch (err: any) {
      // 取消不是失败：它要一直走到 {@link runHandoff} 的收尾（删文档、截消息）
      if (err instanceof HandoffAbortedError) throw err;
      // agent 已经关闭：这不是「文档没写出来」，而是「这段会话已不存在」。换一个执行者接着写，
      // 只会为一个已终止的会话再跑一次全量输入，所以直接把 `closed` 向上抛（调用方需要知道）
      if (err instanceof AgentError && err.code === "closed") throw err;
      if (isAbortError(err, signal)) throw new HandoffAbortedError();
      // 其余一切都不是「模型没写出来」：原样抛给调用方，由它报告失败（宿主 `onFailed`）
      // 并恢复输出开关。
      throw err;
    } finally {
      stopWatchingFailures();
      guard.disarm();
    }
  }

  /**
   * 记忆替换之后，给接手方投一条「去读文档」的指令。
   *
   * 投递失败不算这次交接失败：记忆已经替换完成，这段会话真正要做的事都做完了。队列关闭只可能
   * 是「这段会话在此期间已经结束」，而那种情况不会有人去读这份文档。记一行日志，不向上抛。
   */
  private pushResumeInstruction(agent: SdkAgent, handoffPath: string): void {
    try {
      agent.send({
        content: HandoffService.createResumeInstruction(handoffPath),
        // 用 high：这属于「现在就该做」的事，与用户说的话同级（`Agent.landHigh` 只在工具边界取 high）
        priority: "high",
        source: { kind: "system", label: HANDOFF_RESUME_SOURCE_LABEL },
      });
    } catch (error) {
      this.logger.warn(
        `[handoff] the memory was swapped but the "read the document" instruction could not be delivered to agent ${agent.id}; dropped`,
        error,
      );
    }
  }

  /**
   * 把指令投进 agent 的队列，然后等待本次交接的结论。
   *
   * core 只提供投递（常驻会话只有 `push`，不返回结果），所以这里投递之后等待钩子报告的事实，
   * 不查询状态。会话关闭后 `push` 抛 `AgentError("closed")`，那是调用方违反了前置条件，
   * 这里不处理，让它走到 {@link runSelfHandoff} 的 catch，由那里原样向上抛。
   *
   * ## 为什么这条指令用 `low` 优先级
   *
   * 交接依赖 `HandoffGuardPlugin.onOuterLoopStart` 在指令被取走时关闭输出开关（替换记忆之前
   * 到来的消息会跟着新记忆一起保留下来）。这个钩子只在外循环取件时触发，而内循环的取走点
   * （`Agent.landHigh`，只处理 high 优先级）不会触发它。若取 high 优先级，只要调用 `start()` 与
   * 这次投递之间有人把会话推进到「正在运行」（`start()` 的几条判断只反映当时的状态），指令就会在内
   * 循环里被取走，于是守卫没装上、开关没关闭，整趟交接在没有护栏的情况下替换了记忆。
   *
   * 使用 low 还有一个作用：对方确实在忙时，这条指令会等这一批跑完再被取走，交接因此总是从
   * 空闲状态开始。
   */
  private async pushAndWatch(
    agent: SdkAgent,
    watch: SelfHandoffWatch,
    content: string,
    signal?: AbortSignal,
  ): Promise<SelfHandoffOutcome> {
    // 幂等；不 await，那个 promise 要到本次交接结束才落定
    void agent.start();
    agent.send({
      content,
      // 这条指令用 low 的原因见方法注释（外循环取件时才派发 `onOuterLoopStart`）
      priority: "low",
      // 这条指令由宿主侧（`/handoff` 命令、自动迁移）注入，不是用户说的话，
      // 因此来源标为 system
      source: { kind: "system", label: HANDOFF_SOURCE_LABEL },
    });
    return await this.waitOutcome(watch, signal);
  }

  /** 等待本次交接的结论；取消信号触发时按「被中断」处理（不会比这个更早返回） */
  private async waitOutcome(
    watch: SelfHandoffWatch,
    signal?: AbortSignal,
  ): Promise<SelfHandoffOutcome> {
    if (signal?.aborted) return "interrupted";
    const { raced, stop } = abortRace(signal, "interrupted" as SelfHandoffOutcome);
    try {
      return await Promise.race([watch.outcome, raced]);
    } finally {
      stop();
    }
  }

  /** 等待这一批结束；取消信号触发时也返回（收尾统一在 {@link runHandoff} 处理） */
  private async waitRoundOver(watch: SelfHandoffWatch, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return;
    const { raced, stop } = abortRace<void>(signal, undefined);
    try {
      await Promise.race([watch.over, raced]);
    } finally {
      stop();
    }
  }

  /** 独立摘要：一次模型调用，用同一份 Skill 正文作为规范 */
  private async generateSummary(
    agent: SdkAgent,
    historyText: string,
    handoffPath: string,
    signal?: AbortSignal,
  ): Promise<string> {
    const client = this.client ?? agent.client;
    const wireName = this.wireName ?? agent.model.id;
    const params = this.params ?? agent.params;
    const skillContent = await this.readSkillContent();
    this.throwIfAborted(signal);

    // 请求体的组织方式（system + user、modelConfig 展开、signal 通过 RequestOptions 传递）只在
    // `completeOnce` 实现一次（会话自动标题那类小请求也走它）
    const handoffDoc = await completeOnce({
      client,
      wireName,
      params,
      system: HandoffService.createHandoffInstruction({
        skillContent,
        handoffPath,
        toolsAvailable: false,
      }),
      user: historyText,
      signal,
    });

    if (!handoffDoc.trim()) {
      throw new Error("Failed to generate the handoff document");
    }
    return handoffDoc;
  }

  /** 写入磁盘（只有 `summary` 模式需要；`self` 模式由 agent 的 write 工具完成） */
  private async writeHandoffFile(handoffPath: string, content: string): Promise<void> {
    await fs.mkdir(dirname(handoffPath), { recursive: true });
    await fs.writeFile(handoffPath, content, "utf-8");
  }

  /**
   * 交接文档是否写出来了：文件存在，且不小于 {@link HandoffServiceOptions.minHandoffBytes}。
   *
   * 只检查 `stat`，不读内容：判断「够不够长」不需要读懂写了什么。写到一半、模型只回了一句
   * 「已写好」而一个字没写，都在这一项上体现。
   */
  private async isHandoffFileReady(handoffPath: string): Promise<boolean> {
    try {
      const stat = await fs.stat(handoffPath);
      return stat.isFile() && stat.size >= this.minHandoffBytes;
    } catch {
      return false;
    }
  }

  /** 读取 `handoff` Skill 正文；读不到时回退到内置的备用模板 */
  private async readSkillContent(): Promise<string> {
    if (this.skillDirs.length > 0) {
      const skill = await readSkill(this.skillDirs, HANDOFF_SKILL_ID, { silent: true });
      if (skill?.content?.trim()) return skill.content;
    }
    this.logger.warn(
      `[handoff] ${HANDOFF_SKILL_ID} skill not found, using the built-in fallback template (paths: ${this.skillDirs.join(", ") || "none configured"})`,
    );
    return FALLBACK_HANDOFF_TEMPLATE;
  }

  /** 按 agent 注册一次守卫（`Agent.use()` 没有移除接口，因此复用实例并用开关控制） */
  private ensureGuard(agent: SdkAgent): HandoffGuardPlugin {
    const guard = (this.guard ??= new HandoffGuardPlugin());
    if (!this.guardedAgents.has(agent)) {
      agent.use(guard);
      this.guardedAgents.add(agent);
    }
    return guard;
  }
}
