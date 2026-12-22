import { describe } from "../../app/document.js";
import { passThrough, type Translator } from "../../app/translator/index.js";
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

export type McpTaskCall =
  | { readonly kind: "immediate"; readonly outcome: TaskOutcome<unknown> }
  | { readonly kind: "task"; readonly taskId: string };

export interface McpInputContext {
  readonly sessionId?: string;
}

export class McpTaskBridge {
  private readonly session: TaskEnabledSession<McpInputContext>;

  private readonly adapter: ReturnType<typeof createSessionPortFromClient>;

  private readonly executions = new Map<string, ToolExecution<unknown, McpInputContext>>();

  private readonly settled = new Map<string, TaskOutcome<unknown>>();

  constructor(
    client: Client,

    private readonly server: string,

    private readonly log: Log,

    private readonly port?: McpTaskNoticePort,

    elicitation?: McpElicitationPort,

    private readonly t: Translator = passThrough,
  ) {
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
                  this.t(
                    "无法答复「{server}」的 MCP sampling 请求：本宿主只声明了 elicitation 能力",
                    { server },
                  ),
                );
              },
              roots: () => {
                throw new Error(
                  this.t("无法答复「{server}」的 MCP roots 请求：本宿主只声明了 elicitation 能力", {
                    server,
                  }),
                );
              },
            }),
          }),
    });
  }

  get generation(): "none" | "v1" | "v2" {
    return this.adapter.taskCapabilities.generation;
  }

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

        ...(preference === undefined ? {} : { task: { preference } }),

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

  async getResult(taskId: string): Promise<TaskOutcome<unknown>> {
    const done = this.settled.get(taskId);
    if (done !== undefined) return done;

    const running = this.executions.get(taskId);
    if (running === undefined) {
      throw new Error(
        this.t(
          "MCP 服务器「{server}」上不存在任务「{taskId}」：该任务不是本次运行发起的，或在本进程获知前已结束",
          { server: this.server, taskId },
        ),
      );
    }
    return await running.result();
  }

  async cancel(taskId: string): Promise<void> {
    await this.session.cancelTask(taskId as TaskId);
  }

  async close(): Promise<void> {
    try {
      await this.session.close();
    } finally {
      this.adapter[Symbol.dispose]();
    }
  }

  private async watch(
    taskId: string,
    execution: ToolExecution<unknown, McpInputContext>,
    sessionId?: string,
  ): Promise<void> {
    try {
      const outcome = await execution.result();
      this.settled.set(taskId, outcome);

      const statusMessage =
        outcome.status === "failed" ? outcome.error.message : outcome.task?.statusMessage;
      await this.report(taskId, outcome.status, statusMessage, sessionId);
    } catch (cause) {
      this.log.warn(
        this.t("[mcp] 「{server}」的任务「{taskId}」结束时没有给出结果：{why}", {
          server: this.server,
          taskId,
          why: describe(cause),
        }),
      );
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
      this.log.warn(
        this.t("[mcp] 「{server}」的任务「{taskId}」的结束通知未能送达：{why}", {
          server: this.server,
          taskId,
          why: describe(cause),
        }),
      );
    }
  }
}

export function taskPreferenceOf(
  support: "forbidden" | "optional" | "required" | undefined,
): "prefer" | "require" | "forbid" | undefined {
  if (support === "required") return "require";
  if (support === "optional") return "prefer";
  if (support === "forbidden") return "forbid";
  return undefined;
}
