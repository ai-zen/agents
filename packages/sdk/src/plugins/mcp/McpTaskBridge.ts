/**
 * 一台 MCP 服务器上的任务会话：一次 `tools/call` 到底当场回结果，还是交一个任务句柄。
 *
 * 任务这件事在 2026-07-28 那一版里搬去了扩展轨道（`io.modelcontextprotocol/tasks`），语义跟着变了：
 * 客户端只表达一个偏好，一次调用到底怎么回由服务器在应答里自己决定。这个类就是那条分岔在本仓的
 * 落点 —— 包住官方 `@modelcontextprotocol/ext-tasks` 的 session（旧版
 * `reference/agents/packages/sdk/src/scope/plugins/mcp/mcpTaskBridge.ts:36-70`），只往外露四件确实
 * 要用的东西：发一次调用、按任务 id 取结果、取消一个任务、收掉这一层。
 *
 * 为什么还要自己记两份账（`executions` 与 `settled`）：包里的 `result()` 是个 promise，句柄交出去
 * 之后没有地方再拿到它 —— 而本仓的工具面是「先交句柄、模型稍后用 `get_mcp_task_result` 来取」，
 * 两件事之间隔着好几轮对话，所以句柄与执行对象得在这儿对上号。终态那一份也要留一份：任务跑完之后
 * 再取结果不该变成「没有这个任务」（旧版 `mcpTaskBridge.ts:33-35` 同一条理由）。
 *
 * 这里会出什么错：把 `close()` 写成只关 session。适配器（`createSessionPortFromClient`）是独占的，
 * 它把 `client.fallbackRequestHandler` 这几格换成了自己的，不显式 `[Symbol.dispose]()` 摘掉，
 * 同一个 client 上就再也建不起第二个会话（包里的 `adaptedClients` 那个 WeakSet 会当场抛
 * `An ext-tasks adapter is already active for this Client`）。
 */
import {
  createApplicationInputHandler,
  createSessionPortFromClient,
  withTasks,
  type TaskEnabledSession,
  type TaskOutcome,
  type ToolDeclaration,
  type ToolExecution,
} from "@modelcontextprotocol/ext-tasks/client";
import { toJsonValue, type JsonValue, type TaskId } from "@modelcontextprotocol/ext-tasks/core";
import type { Client } from "@modelcontextprotocol/client";

import type { Log } from "../../app/ports.js";

import type { McpElicitationPort } from "./McpElicitation.js";
import type { McpTaskNotice, McpTaskNoticePort, McpTaskTerminalStatus } from "./McpTaskNotice.js";

/** 一次调用的两种结局：当场有结果，或者交回一个任务句柄 */
export type McpTaskCall =
  | { readonly kind: "immediate"; readonly outcome: TaskOutcome<unknown> }
  | { readonly kind: "task"; readonly taskId: string };

/**
 * 一次调用随身带的那一格：发起它的那段会话。
 *
 * 它进 `applicationContext` 而不是另立一张「调用 → 会话」的表：任务可能跑很久，等服务器中途要输入时
 * 再去查那张表，得有人负责它什么时候过期；压在调用上，包自己带着它走到每一次输入交换。
 */
export interface McpInputContext {
  readonly sessionId?: string;
}

/**
 * 一条连接上的任务会话：发一次调用、按任务 id 取结果、取消一个任务、收掉这一层。
 *
 * `withTasks()` 的 `onInputRequest` 这一格接的是 elicitation（旧版 `mcpTaskBridge.ts:49-80` 的
 * `elicit`，实参是 `McpConnectionManager` 里那个 `fulfilElicitation`）：服务器在任务中途要人填一张表
 * （2026-07-28 那一代的 `input_required`，或者 v1 任务的 `input_required` 状态），就把它挂到发起这次
 * 调用的那段会话上，等人填完再接着跑。问表的那一份在 `McpElicitation.ts`，这一层只把「哪一段会话」
 * 带过去 —— 那一格是 `applicationContext`（`call()` 把它压在调用上），不是按客户端记的那本栈：
 * 任务可能跑很久，等服务器要输入时栈顶早就换成别的调用了。
 *
 * `sampling` 与 `roots` 那两档回一句「这台宿主只声明了 elicitation」：没声明的能力服务器不该要，
 * 真要了也只能说清做不到 —— 编一个 `roots` 列表或一份模型答复比回一个错更坏。
 *
 * 2025 那一代的服务器不走这一格：那一代的 elicitation 是**对端请求**（一条真 `elicitation/create`），
 * 它由连接上直接登记的那个处理器接（`McpConnections.doConnect` 那句 `setRequestHandler`）。
 * 两代两种问法、一本账（`McpElicitation.ts`）：不管哪一代进来，挂的都是同一张表、回的都是同一套三态。
 * 接住它需要两件东西，两件都已经在：握手到现代协议那一档（今天停在 2025-11-25，见
 * `McpConnections.ts` 文件头第 3 条），以及包里要的 `rawDispatch`（SDK 只有 `request()` 一条发请求
 * 的口，理由写在 `McpConnections.taskBridgeOf` 的注释里）。
 */
export class McpTaskBridge {
  private readonly session: TaskEnabledSession<McpInputContext>;
  /** 包在 client 外的那层适配器：关的时候要显式摘掉，否则同一个 client 不能再套第二个 */
  private readonly adapter: ReturnType<typeof createSessionPortFromClient>;
  /** 任务 id → 还在跑的那次执行 */
  private readonly executions = new Map<string, ToolExecution<unknown, McpInputContext>>();
  /** 任务 id → 终态（已跑完的那些，供事后取结果） */
  private readonly settled = new Map<string, TaskOutcome<unknown>>();

  constructor(
    client: Client,
    /** 服务器名（配置里的那个 id）：清单对账、日志、通知里都用它 */
    private readonly server: string,
    /** 日志那一格：这条桥上「没落成终态」「终态送不出去」各一行，写到哪儿由根上的那一格定 */
    private readonly log: Log,
    /** 通知的投递口；不注入就没有人接得住任务终态（测试、一次性装配） */
    private readonly port?: McpTaskNoticePort,
    /** 任务中途要人填表那一格；不注入就没有人答得了那种问题（测试、一次性装配） */
    elicitation?: McpElicitationPort,
  ) {
    // 这两行成立的条件比看上去窄。包判「v2」的判据是
    // `client.getProtocolEra() === 'modern'` 加上服务器声明了 `io.modelcontextprotocol/tasks`
    // 扩展（`ext-tasks/dist/client/sdk-client-adapter.js:27-40` 的 `clientTaskCapabilities`），
    // 那一格要 `rawDispatch` 与 `v2RequestFraming` 两格，缺了当场抛 `TypeError`
    // （同文件 `:257-259`）。本仓给不出这两格（理由在 `McpConnections.taskBridgeOf` 的注释里），
    // 加上这条连接的握手停在 2025 那一代，所以这里建出来的只可能是 `v1` 或 `none` 两档。
    this.adapter = createSessionPortFromClient(client, server);
    this.session = withTasks<McpInputContext>(this.adapter, {
      ...(elicitation === undefined
        ? {}
        : {
            onInputRequest: createApplicationInputHandler<McpInputContext>({
              elicitation: (request, context) =>
                elicitation(context.applicationContext.sessionId, request.params),
              sampling: () => {
                throw new Error(
                  `Cannot answer an MCP sampling request on "${server}": this host declares only the elicitation capability`,
                );
              },
              roots: () => {
                throw new Error(
                  `Cannot answer an MCP roots request on "${server}": this host declares only the elicitation capability`,
                );
              },
            }),
          }),
    });
  }

  /**
   * 这条连接落在任务哪一档（`none` / `v1` / `v2`）：包的判据是「握手协商出来的那一代 + 服务器
   * 有没有声明任务能力」（`ext-tasks/dist/client/sdk-client-adapter.js:27-40`）。
   *
   * 只给自验与排查看：本仓的握手停在 2025-11-25（见文件头），所以这里只可能是 `none` 或 `v1`；
   * 这一格可读，是为了让「停在 2025 那一档」这句话在用例里是一个事实，而不是一句转述。
   */
  get generation(): "none" | "v1" | "v2" {
    return this.adapter.taskCapabilities.generation;
  }

  /**
   * 发一次调用。
   *
   * 两种结局都从这里出去：当场有结果就交结果；服务器把它当任务就交任务 id，且不在这条路上等 ——
   * 终态与结果由 {@link watch} 那一侧接着，跑完往发起调用的那段会话投一条通知。
   *
   * `sessionId` 是发起这次调用的那段会话（`ToolCallContext.sessionId` 现读）：被派出去的子 Agent、
   * 一次性执行体没有这一段，那时任务照旧留在服务器上，只是没有会话可回报。
   */
  async call(input: {
    readonly tool: string;
    readonly args: Record<string, unknown>;
    readonly declaration?: ToolDeclaration;
    readonly sessionId?: string;
    readonly signal?: AbortSignal;
  }): Promise<McpTaskCall> {
    const preference = taskPreferenceOf(input.declaration?.taskSupport);
    const execution = await this.session.callTool(
      input.tool,
      toJsonValue(input.args) as Readonly<Record<string, JsonValue>>,
      {
        ...(input.declaration === undefined ? {} : { declaration: input.declaration }),
        // 2025 那一版要客户端在请求里提议才可能拿到任务，所以档位是 `optional` / `required` 时
        // 都要说话；`forbidden`（含没声明）就明确不要，别拿任务参数去撞一个不接任务的服务器
        ...(preference === undefined ? {} : { task: { preference } }),
        // 这一段会话随身带着：服务器中途要人填表时，表挂在它名下（见文件头那一格）
        applicationContext: input.sessionId === undefined ? {} : { sessionId: input.sessionId },
        ...(input.signal === undefined ? {} : { signal: input.signal }),
      },
    );

    if (execution.kind === "immediate") {
      return { kind: "immediate", outcome: await execution.result() };
    }

    const taskId = execution.handle.taskId;
    this.executions.set(taskId, execution);
    void this.watch(taskId, execution, input.sessionId);
    return { kind: "task", taskId };
  }

  /** 按任务 id 等结果：还在跑就等它跑完，已经跑完就给留下的那一份 */
  async getResult(taskId: string): Promise<TaskOutcome<unknown>> {
    const done = this.settled.get(taskId);
    if (done !== undefined) return done;

    const running = this.executions.get(taskId);
    if (running === undefined) {
      throw new Error(
        `MCP 服务器「${this.server}」上没有任务「${taskId}」：它不是在这一次运行里发起的，或者在这个进程知道它之前就已经结束了`,
      );
    }
    return await running.result();
  }

  /** 让服务器停掉一个任务；停不掉的原因由包那一侧抛出来，原样往上抬 */
  async cancel(taskId: string): Promise<void> {
    await this.session.cancelTask(taskId as TaskId);
  }

  /** 收掉这一层：先关会话，再把适配器从 client 上摘掉（见文件头最后一段） */
  async close(): Promise<void> {
    try {
      await this.session.close();
    } finally {
      this.adapter[Symbol.dispose]();
    }
  }

  /** 等终态、留下结果、投一条通知；这里没有人接得住异常，一律落一行日志 */
  private async watch(
    taskId: string,
    execution: ToolExecution<unknown, McpInputContext>,
    sessionId?: string,
  ): Promise<void> {
    try {
      const outcome = await execution.result();
      this.settled.set(taskId, outcome);
      await this.report(taskId, outcome.status, statusMessageOf(outcome), sessionId);
    } catch (cause) {
      this.log.warn(`[mcp] task "${taskId}" of "${this.server}" ended without an outcome: ${describe(cause)}`);
    } finally {
      this.executions.delete(taskId);
    }
  }

  private async report(
    taskId: string,
    status: McpTaskTerminalStatus,
    statusMessage: string | undefined,
    sessionId?: string,
  ): Promise<void> {
    const port = this.port;
    // 不知道是谁发起的（一次性执行体、或者没接投递口）：没有会话可投
    if (port === undefined || sessionId === undefined) return;

    const notice: McpTaskNotice = {
      server: this.server,
      taskId,
      status,
      ...(statusMessage === undefined ? {} : { statusMessage }),
    };
    try {
      await port.deliver(sessionId, notice);
    } catch (cause) {
      // 投递口自己那一侧已经把「会话不在」变成 `false`：走到这里的都是它没料到的错
      this.log.warn(`[mcp] could not deliver the end of task "${taskId}" of "${this.server}": ${describe(cause)}`);
    }
  }
}

/**
 * 工具声明的那一档 → 这次调用怎么提议。
 *
 * 三档不是本仓发明的：`tools/list` 里每个工具的 `execution.taskSupport` 就是这三格，只是现在由
 * 声明推出来、不再由模型在参数里说 —— 新扩展里「用不用任务」是服务器在应答时决定的，客户端能表的
 * 只有这个偏好（旧版 `mcpTaskBridge.ts:200-216` 的同一张表）。
 *
 * 导出只为用例：这张表在 wire 上看不见（请求里那一格要一台真会接任务的服务器才回得出东西），
 * 而它又是「`forbidden` 与 `optional` 不能长成同一个」这处判断的唯一落点。
 */
export function taskPreferenceOf(
  support: "forbidden" | "optional" | "required" | undefined,
): "prefer" | "require" | "forbid" | undefined {
  if (support === "required") return "require";
  if (support === "optional") return "prefer";
  if (support === "forbidden") return "forbid";
  return undefined;
}

/** 终态那句说明：失败时服务器给的原因在 `error` 里，其余情况在任务对象上（取消也会带一句） */
function statusMessageOf(outcome: TaskOutcome<unknown>): string | undefined {
  return outcome.status === "failed" ? outcome.error.message : outcome.task?.statusMessage;
}

function describe(cause: unknown): string {
  if (cause instanceof Error) return cause.message;
  return String(cause);
}
