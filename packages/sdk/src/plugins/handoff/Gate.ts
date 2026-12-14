/**
 * 交接那一趟的门（旧版 `HandoffGuardPlugin`，`reference/agents/packages/sdk/src/runtime/
 * HandoffGuardPlugin.ts:1-60` 的文件头自述）：一个插件干**两件事**。
 *
 * - **门**（`onToolStart`）：交接那一趟只放行「写交接文档」的那一次工具调用，其余一律**软拒** ——
 *   返回一句字符串。软拒不杀循环：内核把那句字符串当成那条 tool 消息的正文回给模型，模型读到引导
 *   （「只允许写交接文档」）能自己转回正题。抛错则会穿到 `start()` 外面，那一段此后投进去也不动。
 * - **结果**（`onToolEnd`）：那次写文档跑完了，看它是不是写到了那个路径 —— 判据是那次调用的输入与
 *   结果，不是状态，也不是模型说的话。
 *
 * **关闸不在这里**（「一个关闸者」）：交接那一趟开始之后这一段不能再取新活（换之前落进来的话会被
 * 一起挪进存档，等于从新记忆里消失），但那一道闸归 `runDocument`（`Document.ts` 的
 * `closeGateForTrip`：关在交接那一批被取走那一拍，收口由 `runDocument` 按三档收场处置 —— 成与失败
 * 开回来，用户按中断那一路停在关着，见账 4.11）。这里若也关一次，`runDocument` 会把自己那一次判成
 * 「本来就关着」（它的 `closedGate` 是这一趟的局部值：判成 `false` 就等于认定那是用户自己的暂停，
 * 收口不碰它），于是这一趟关过的那道闸没了认领的人 —— 成功那一档会让这一段停在暂停，与账 4.25 相反。
 * 这里只留「这一批带着交接指令」那个标记（`carrying`）：它说的是「这一批的收口算不算这一趟的」。
 *
 * 四格结局（旧版 `:20-40` 那一带的类型，只说事实、不看模型说的话）：
 * - `written`：写这份文档的那次工具调用跑完了；
 * - `interrupted`：被中断（用户按了中断），或者取消信号响了；
 * - `gone`：这一段已经不在了（关门 / 硬杀）；
 * - `missing`：那一批收口了，还是没见到写这份文档的那次调用。
 *
 * **两个坑，写在这里免得再踩一次**：
 *
 * ① **路径归一必须与 `write` 工具同一口径**。工具那边是 `resolveIn(ctx.cwd, path)`
 * （`builtin/WriteTool.ts` 的 `call`，`ctx.cwd` 来自 `ToolCallContext.cwd` —— 那一段会话挂的项目
 * 目录）。门里若按 `process.cwd()` 归一，模型写对了也会被判成「写错路径」：它照着指令里那个绝对
 * 路径写，门拿宿主进程的当前目录去比，两边说的不是同一个路径 —— 于是模型一路重试到批尾，最后报
 * 「没写出文档」，而盘上那份文档明明在。所以：**门只用 `resolveIn(...)`，只读 `ToolCallContext.cwd`，
 * `process.cwd()` 一次都不出现**（`arm` 的第二个参数就是这一格，不给缺省值）。
 *
 * ② **工具名不许造第二份字符串**。`write` 那个名字是 `builtin/WriteTool.ts:17` 上的实例字段
 * （`readonly name = "write"`），这里直接 `new WriteTool()` 读它，同一条规矩给那六把「改工作区」的
 * 工具（`edit` / `batch_edit` / `rm` / `rename` / `mkdir` / `copy`）。抄一份字面量的话，改名那天
 * 门还在拦一个已经不存在的名字，或者放行一个该拦的。
 *
 * **为什么是「同一实例 + 开关」而不是每次交接造一份新的门**：中间件是安装期定下的**一份**（`§6.2`），
 * 而「这一段那一份门」按会话记在模块服务上（`gatesOf`），交接一趟记一个的话，那张表就随趟数无限增长
 * （每一份此后都还在被调用，哪怕早就让行了）。所以 `arm()` 上开关、`disarm()` 下开关（旧版
 * `:1009-1015` 同一手法）。
 *
 * **边界（这不是安全边界）**：挡不住 `exec` 里 `echo > file`、`cat > file <<EOF`，本插件降低的是
 * 误改代码的概率，不是沙箱。参数解析失败（`parsedArgs` 为 `undefined`）**不算放行**：`write` 会被
 * 当成「没给路径」而拒掉 —— 宁可让模型重试一次，也不放一个看不清的写操作过去。
 */
import type {
  Agent,
  AgentHooks,
  OuterLoopContext,
  ToolCallContext,
  ToolHookContext,
} from "@ai-zen/agents-core";
import { AgentNS } from "@ai-zen/agents-core";

import { BatchEditTool } from "../builtin-tools/BatchEditTool.js";
import { CopyTool } from "../builtin-tools/CopyTool.js";
import { EditTool } from "../builtin-tools/EditTool.js";
import { MkdirTool } from "../builtin-tools/MkdirTool.js";
import { resolveIn } from "../builtin-tools/resolve.js";
import { RenameTool } from "../builtin-tools/RenameTool.js";
import { RmTool } from "../builtin-tools/RmTool.js";
import { WriteTool } from "../builtin-tools/WriteTool.js";
import { isHandoffEntry } from "./Document.js";

/**
 * 写文件那把手的名字：类上那一格（`builtin/WriteTool.ts:17`）。**不在这里写字面量** —— 理由见文件头
 * 第 ② 条。这一格里要的只有名字，所以实例造一次就够（它没有状态）。
 */
const WRITE_TOOL = new WriteTool();

/**
 * 交接回合里一律拒掉的那几把「改工作区」的工具：名字同样从类上取，理由同 {@link WRITE_TOOL}。
 * `write` 不在这一格里 —— 它单独判路径（它是唯一可能被放行的那一把）。
 */
const WRITE_TOOLS = new Set<string>([
  new EditTool().name,
  new BatchEditTool().name,
  new RmTool().name,
  new RenameTool().name,
  new MkdirTool().name,
  new CopyTool().name,
]);

/**
 * 自交接这一趟的结局。四格都只说事实，不看模型说的话（旧版 `SelfHandoffOutcome`）。
 */
export type SelfHandoffOutcome = "written" | "interrupted" | "gone" | "missing";

/**
 * 挂上守卫之后拿到的两个承诺：
 * - `outcome`：那次写文档的结果（四格见 {@link SelfHandoffOutcome}）；
 * - `over`：这一批收口了 —— 此后这一段的消息不会再长，谁要接着动这份记忆就得等它。
 *
 * 两个 promise 都**一定会有答案**：`disarm()` 会给还没落定的那两个各一个
 * （`missing` 与「收口了」）。谁在等它们，都不该因为收摊而永远等下去。
 */
export interface SelfHandoffWatch {
  readonly outcome: Promise<SelfHandoffOutcome>;
  readonly over: Promise<void>;
}

/**
 * 交接期间的守卫：门 + 那次写文档的观察点（关闸不在这里，见文件头）。
 *
 * 这一段自己在**哪几档**上说话（`§6.3` 的阶段名就是钩子名去掉 `on`）：
 * - `onToolStart`：能拒的那一档（软拒，返回一句字符串）；
 * - `onToolEnd` / `onOuterLoopStart` / `onOuterLoopEnd` / `onAbort` / `onStop` / `onKill`：只观察。
 *
 * 装法变了（`§6.1` 的第一个口）：这几档现在是 `plugins/handoff` 在 `install` 里按阶段登记的中间件，
 * 中间件是装上就一直在的**一份**，于是「这一段那一份门」按会话 id 记在模块服务上
 * （`plugins/handoff/Handoff.ts` 的 `gates`，照 `plugins/guard/Guard.ts` 的 `books` 写），
 * 由 {@link gatesOf} 取到。此后每一趟交接 `arm()` / `disarm()`。没 `arm` 时门完全让行：几个钩子第一句
 * 都是「没在交接就返回」。
 */
export class HandoffGate implements AgentHooks {
  /** 当前交接文档的绝对路径；`undefined` 表示没在交接（完全让行） */
  private handoffPath?: string;

  /** 结果落定的那一手（已经有结论之后再来的不算） */
  private conclude?: (outcome: SelfHandoffOutcome) => void;
  /** 这一批收口的那一手 */
  private concludeRound?: () => void;
  /** 交接那条指令进了这一批没有：没认出它，这一批的收口就与守卫无关 */
  private carrying = false;

  /**
   * 进入交接：只允许写 `handoffPath`，并交出这一趟的两个观察点。
   *
   * **`cwd` 是必填的，缺省不取 `process.cwd()`**（文件头第 ① 条那个坑）：它必须是这一段会话挂的项目
   * 目录（`session.agent.cwd`，也就是工具调用里 `ToolCallContext.cwd` 那一格），门才与 `write` 工具
   * 按同一个基准归一。
   *
   * 每次交接重造一份承诺：上一趟的结论不留给下一趟看。
   */
  arm(handoffPath: string, cwd: string): SelfHandoffWatch {
    // 与 `write` 工具同一处实现、同一个基准：门算出来的路径与它真写下去的那个必须是同一个串
    this.handoffPath = resolveIn(cwd, handoffPath);
    this.carrying = false;

    let settled = false;
    let ended = false;
    const outcome = new Promise<SelfHandoffOutcome>((resolve) => {
      this.conclude = (value) => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
    });
    const over = new Promise<void>((resolve) => {
      this.concludeRound = () => {
        if (ended) return;
        ended = true;
        resolve();
      };
    });
    return { outcome, over };
  }

  /**
   * 离开交接：完全让行。还没落定的两件承诺在这里一并给个答案（见 {@link SelfHandoffWatch}）。
   *
   * 这里是「这一趟结束了」的唯一收摊处：`written` / `interrupted` / `gone` 三条路各自落定之后，
   * 调用方再 `disarm()`，门就彻底让开了。
   */
  disarm(): void {
    this.conclude?.("missing");
    this.concludeRound?.();
    this.handoffPath = undefined;
    this.carrying = false;
    this.conclude = undefined;
    this.concludeRound = undefined;
  }

  /** 此刻在不在交接回合（给上层与自验看的一格，不参与判定） */
  get armed(): boolean {
    return this.handoffPath !== undefined;
  }

  /**
   * 门：交接期间只放行写这份文档的那一次工具调用。
   *
   * 三种判决：
   * - `write` 且目标是那份文档 → 放行（返回 `undefined`）；
   * - `write` 但目标是别的路径（或者参数里根本没有路径）→ 软拒，把那份文档的路径再说一遍；
   * - 其余「改工作区」的六把 → 软拒，说清交接回合里只该写那份文档；
   * - 别的工具（`read` / `exec` / `ls` …）→ 放行：这一趟允许它核实真实状态，那是产出质量的一部分。
   *
   * **软拒而不是抛错**：抛错会穿出循环，把这一段按死；返回字符串只是一条 tool 消息的正文，
   * 模型自己转回来。这也正是「硬线拒」与「门拒」在 `denied` 事件里分得开的原因（`hook` 不同：
   * 硬线在 `onInnerLoopStart`，门在 `onToolStart`，见 `Document.ts` 的 `HARD_LINE_HOOK`）。
   */
  onToolStart({ toolCall }: ToolHookContext): string | undefined {
    const handoffPath = this.handoffPath;
    if (handoffPath === undefined) return undefined;

    const name = toolCall.tool_call?.function?.name ?? "";

    if (name === WRITE_TOOL.name) {
      if (this.documentPathOf(toolCall) === handoffPath) return undefined;
      return `During the handoff round the only allowed write is the handoff document: ${handoffPath} (pass that path to ${WRITE_TOOL.name} exactly as given), start writing now.`;
    }

    if (WRITE_TOOLS.has(name)) {
      return `Modifying the workspace is not allowed during the handoff round (${name}): your only task is to write the handoff document to ${handoffPath}.`;
    }

    return undefined;
  }

  /**
   * 那次写文档的结果回来了：跑完就是「写完了」，标成 `Aborted` 就是「被中断」。
   *
   * 只看「工具名 + 路径」都对得上的那一次：别的写操作要么已经被门拒了（拒掉的不会触发
   * `onToolEnd` —— 内核只对真的跑过的工具发这一钩），要么与这份文档无关。
   */
  onToolEnd({ toolCall }: ToolHookContext): void {
    const handoffPath = this.handoffPath;
    if (handoffPath === undefined) return;
    if (this.documentPathOf(toolCall) !== handoffPath) return;
    const status = toolCall.resultMessage?.status;
    this.conclude?.(status === AgentNS.MessageStatus.Aborted ? "interrupted" : "written");
  }

  /**
   * 这一批从队里取走了：里面带着交接那条指令 —— 这一批的收口才算守卫的。
   *
   * **不在这里关输出闸**（「一个关闸者」，见文件头）：关闸归 `runDocument` 那一趟，这一处只认这一批的
   * 来历。认的是来源标签（`HANDOFF_SOURCE_LABEL`，与投递那一处同一个常量），不看正文。
   */
  onOuterLoopStart({ entries }: OuterLoopContext): void {
    if (this.handoffPath === undefined) return;
    if (!entries.some((entry) => isHandoffEntry(entry))) return;
    this.carrying = true;
  }

  /**
   * 这一批收口：还没见到那次写就是「没写出来」，顺带把「这一批完了」告诉等着的人。
   *
   * 收口只能由内核的钩子报：那一拍之后这一批的消息不再增长，谁要接着动这份记忆都得等它。
   */
  onOuterLoopEnd(): void {
    if (this.handoffPath === undefined || !this.carrying) return;
    this.carrying = false;
    this.conclude?.("missing");
    this.concludeRound?.();
  }

  /** 有人按了停：这一趟不写了，也不算写失败（`onAbort` 是意图本身，不是闸的副作用） */
  onAbort(): void {
    if (this.handoffPath === undefined) return;
    this.conclude?.("interrupted");
  }

  /** 关门 / 硬杀：这一段已经不在了 */
  onStop(): void {
    if (this.handoffPath === undefined) return;
    this.conclude?.("gone");
  }

  onKill(): void {
    this.onStop();
  }

  /**
   * 这一次工具调用写的是哪个路径（不是 `write`、或者参数里没有路径 → `undefined`）。
   *
   * 归一用的是 **`resolveIn(toolCall.cwd, raw)`** —— 与 `WriteTool.call` 里那一行逐字同一个函数、
   * 同一个基准（文件头第 ① 条）。这里读的是 `ToolCallContext.cwd`，不是宿主进程的当前目录。
   */
  private documentPathOf(toolCall: ToolCallContext): string | undefined {
    if (toolCall.tool_call?.function?.name !== WRITE_TOOL.name) return undefined;
    const raw = toolCall.parsedArgs?.path;
    if (typeof raw !== "string" || raw.trim() === "") return undefined;
    return resolveIn(toolCall.cwd, raw);
  }
}

/**
 * 交接模块按会话记的那几份门（`app.handoff` 上那两格，`plugins/handoff/Handoff.ts` 实现）。
 *
 * 为什么门要按会话记在模块服务上，而不是回到 `Session` 上一格字段：
 * - 门现在是 `app.pipeline("toolStart")` 等几档上的中间件（`§6.1` 的第一个口），而中间件是**装上就
 *   一直在的一份**（`§6.2`：列表在安装期定下）—— 它手里只有 `ctx.agent`，没有「这一段」的实例；
 * - 开与关那一头（`Document.writeBySelf`，也就是 `arm` / `disarm`）手里只有会话 id；
 * - 两边因此只能靠会话 id 认出对方。键取会话 id、换执行体重开一份、会话没了就摘，与
 *   `plugins/guard/Guard.ts` 的 `books` 同一个写法。
 */
export interface HandoffGates {
  /** 进入交接：只允许写这一份文档，并交出这一趟的两个观察点（`Gate.ts` 的 `arm`） */
  arm(sessionId: string, handoffPath: string, cwd: string): SelfHandoffWatch;
  /** 离开交接：门完全让行，没落定的两个承诺各给一个答案 */
  disarm(sessionId: string): void;
}

/**
 * 根上那一格（`app.handoff`）：交接模块自己 `provide` 挂上去的那一份服务。
 *
 * 为什么按名字从根上取、而不是把服务塞进 `DocumentDeps` 再把那份 deps 传遍每一处调用点：`Ask.ts`
 * 的簿子按**根的身份**记（`books` 是 `WeakMap<object, …>`）—— 传一份「根的那几格 + 服务」的拷贝下去，
 * 两次调用就是两个对象、两本账，而那种坏法一声不响（问过的段再问一遍、当时挂着的那一问不再复用）。
 * 所以根照旧原样传到每一处，服务在这里按名字取一次。
 *
 * 取不到只可能是装配错了：交接这一趟的三条过程、这门那几档中间件都是这一颗插件登记的，所以走到
 * 「要写文档」这一步而根上没有这一格，说明有谁绕开了模块直接调 `Document` —— 报出来，不让行。
 */
export function gatesOf(app: object): HandoffGates {
  const cell = (app as { readonly handoff?: unknown }).handoff;
  if (cell === undefined) {
    throw new Error(
      "根上没有 app.handoff：交接这一趟要的那一份门没挂上（交接这一模块没装？）。" +
        "`Document` 只该由这一颗插件起的那几条路调用",
    );
  }
  return cell as HandoffGates;
}

/**
 * 这一段会话的 id；认不出「这一段」时是 `undefined`。
 *
 * 内核把会话 id 记在 `AgentContext.sessionId` 上，而那一格在类型上是**可选**的（一次性执行体与某一段
 * 会话无关）。交接这一模块判的全部是「这一段会话」身上的事（它那一行上的两条线、这一段那一份门），
 * 认不出会话就没有这件事可判 —— 让行，这不是兜底：交接本来就不属于一次性执行体，那种执行体一辈子
 * 也不会 `arm` 一次门，而 `HandoffGate` 自己那几个钩子在没 `arm` 时第一句也是「没在交接就返回」。
 *
 * 与 `plugins/guard/Guard.ts` 的 `sessionIdOf` 取舍不同，因为两处判的东西不同：硬线判的是「这一次
 * 请求带上去多少输入」，任何一颗执行体都有这一格，认不出会话说明它挂错了位置，所以那里选择报出来
 * （能拒的钩子抛错＝不放行）。而这里的正确答案就是让行。
 *
 * 真实装配里这一格总有值：`app.pipelines.hooks()` 只交给会话执行体（`Sessions.bootstrap` 那一次
 * `agent.use`），一次性执行体那一侧拿的是 `hardLineOf`（`session/oneShot.ts` 与子代理那几处）。
 */
export function sessionIdOf(agent: Agent | undefined): string | undefined {
  return agent?.sessionId;
}
