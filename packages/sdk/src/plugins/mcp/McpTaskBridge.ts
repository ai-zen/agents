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
  | { readonly kind: "task"; readonly task_id: string };

export interface McpInputContext {
  readonly session_id?: string;
}

export interface McpTaskBridgeOptions {
  readonly client: Client;
  readonly server: string;
  readonly log: Log;
  readonly port?: McpTaskNoticePort;
  readonly elicitation?: McpElicitationPort;
  readonly t?: Translator;
}

export class McpTaskBridge {
  private readonly server: string;
  private readonly log: Log;
  private readonly port?: McpTaskNoticePort;
  private readonly t: Translator;
  private readonly session: TaskEnabledSession<McpInputContext>;

  private readonly adapter: ReturnType<typeof createSessionPortFromClient>;

  private readonly executions = new Map<string, ToolExecution<unknown, McpInputContext>>();

  private readonly settled = new Map<string, TaskOutcome<unknown>>();

  constructor(options: McpTaskBridgeOptions) {
    const { client, server, elicitation } = options;
    this.server = server;
    this.log = options.log;
    this.port = options.port;
    this.t = options.t ?? passThrough;
    this.adapter = createSessionPortFromClient(client, server);
    this.session = withTasks<McpInputContext>(this.adapter, {
      ...(elicitation === undefined
        ? {}
        : {
            onInputRequest: createApplicationInputHandler<McpInputContext>({
              elicitation: (request, context) =>
                elicitation(context.applicationContext.session_id, request.params),
              sampling: () => {
                throw new Error(
                  this.t(
                    'Cannot answer an MCP sampling request on "{server}": this host declares only the elicitation capability',
                    { server },
                  ),
                );
              },
              roots: () => {
                throw new Error(
                  this.t(
                    'Cannot answer an MCP roots request on "{server}": this host declares only the elicitation capability',
                    {
                      server,
                    },
                  ),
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
    readonly session_id?: string;
    readonly signal?: AbortSignal;
  }): Promise<McpTaskCall> {
    const preference = taskPreferenceOf(input.declaration?.taskSupport);
    const execution = await this.session.callTool(
      input.tool,
      toJsonValue(input.args) as Readonly<Record<string, JsonValue>>,
      {
        ...(input.declaration === undefined ? {} : { declaration: input.declaration }),

        ...(preference === undefined ? {} : { task: { preference } }),

        applicationContext: input.session_id === undefined ? {} : { session_id: input.session_id },
        ...(input.signal === undefined ? {} : { signal: input.signal }),
      },
    );

    if (execution.kind === "immediate") {
      return { kind: "immediate", outcome: await execution.result() };
    }

    const task_id = execution.handle.taskId;
    this.executions.set(task_id, execution);
    void this.watch(task_id, execution, input.session_id);
    return { kind: "task", task_id };
  }

  async getResult(task_id: string): Promise<TaskOutcome<unknown>> {
    const done = this.settled.get(task_id);
    if (done !== undefined) return done;

    const running = this.executions.get(task_id);
    if (running === undefined) {
      throw new Error(
        this.t(
          'MCP server "{server}" has no task "{task_id}": the task was not started by this run, or it ended before this process learned of it',
          { server: this.server, task_id },
        ),
      );
    }
    return await running.result();
  }

  async cancel(task_id: string): Promise<void> {
    await this.session.cancelTask(task_id as TaskId);
  }

  async close(): Promise<void> {
    try {
      await this.session.close();
    } finally {
      this.adapter[Symbol.dispose]();
    }
  }

  private async watch(
    task_id: string,
    execution: ToolExecution<unknown, McpInputContext>,
    session_id?: string,
  ): Promise<void> {
    try {
      const outcome = await execution.result();
      this.settled.set(task_id, outcome);

      const statusMessage =
        outcome.status === "failed" ? outcome.error.message : outcome.task?.statusMessage;
      await this.report(task_id, outcome.status, statusMessage, session_id);
    } catch (cause) {
      this.log.warn(
        this.t('[mcp] task "{task_id}" of "{server}" ended without an outcome: {why}', {
          server: this.server,
          task_id,
          why: describe(cause),
        }),
      );
    } finally {
      this.executions.delete(task_id);
    }
  }

  private async report(
    task_id: string,
    status: McpTaskTerminalStatus,
    statusMessage: string | undefined,
    session_id?: string,
  ): Promise<void> {
    const port = this.port;

    if (port === undefined || session_id === undefined) return;

    const notice: McpTaskNotice = {
      server: this.server,
      task_id,
      status,
      ...(statusMessage === undefined ? {} : { statusMessage }),
    };
    try {
      await port.deliver(session_id, notice);
    } catch (cause) {
      this.log.warn(
        this.t('[mcp] could not deliver the end of task "{task_id}" of "{server}": {why}', {
          server: this.server,
          task_id,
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
