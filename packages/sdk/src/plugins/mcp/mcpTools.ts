/**
 * 五把工具：`load_mcp`（把某台服务器的清单加载进上下文）、`call_mcp_tool`（调一次它的工具）、
 * `read_mcp_resource`（读一次它的资源），外加任务那两条 —— `get_mcp_task_result`（按任务 id 取回
 * 结果）与 `cancel_mcp_task`（让服务器停掉它）。
 *
 * 前四把是两套：`load_mcp` 交回的清单里列了资源与技能，读它们的那一把就是 `read_mcp_resource` ——
 * 只有清单而没有读的那一把，等于把模型读不到的东西披露给它看。任务那两把与 `call_mcp_tool` 也是一
 * 套：一次调用可能当场回结果、也可能交回一个任务句柄（`McpTaskBridge`），拿到句柄之后总得有路
 * 取结果、有路取消，否则句柄就是一句「你自己等着」的废话。
 *
 * 声明、参数、返回形状、长输出那一条、媒体块的处置**全部照旧版** `mcpTools.ts` 搬过来，改动只有
 * 下面这几处，都是「新仓没有那个东西」的差价：
 *
 * 1. **没有 `CallbackTool`**：这里实现 `Tool`（三个声明格 + 一次 `call`），声明就是模型看见的那三格。
 * 2. **没有 `ToolEnv`**：上限从根上现取（`config.maxToolOutput`，出厂值与旧版同一个 32768 ——
 *    旧版 `mcpTools.ts:266` 那一步 `?? DEFAULT_MAX_TOOL_OUTPUT` 在新仓由 `Config` 自己做）。
 * 3. **媒体不再是 `fileToContentSection()`**（旧版 `:167-195`，那是「上传 Files API 还是内联」的选择）。
 *    新仓的字节只有一条路：进素材域，历史里带 `assetId`，出网那一刻由方言决定发 `file_id` 还是
 *    base64（`models/ChatCompletionsModel.ts:157-180`）。所以图片 → 素材块 `{type:"image", assetId}`；
 *    非图片（音频 / PDF / 其它 blob）没有对应的本机块，仍走旧版那一支 `{type:"file", file_data}` 内联。
 *    旧版「模型看不见图时退化为一句提示」照搬（`:294-303`）：非视觉模型收到 `image_url` 会 4xx。
 * 4. **任务那一片照旧版的语义重做**（旧版 `mcpTaskBridge.ts` / `mcpTaskNotice.ts`，本仓在
 *    `plugins/mcp/McpTaskBridge.ts` / `plugins/mcp/McpTaskNotice.ts`）：一次调用走桥，服务器当场回就还是那个结果，
 *    交回句柄就回一段 JSON 说清「这是任务、id 是多少、用哪把工具带哪两个参数去取」。与旧版的差价
 *    只有一处：通知直接投进本仓的会话域（旧版那一半在宿主里，因为那边的会话表在宿主手上）。
 * 5. **elicitation 接回来了**（`withElicitationOwner` 那一层在旧版 `elicitation.ts`，本仓是
 *    `plugins/mcp/McpElicitation.ts`）：`call_mcp_tool` 与 `read_mcp_resource` 在发请求之前把这一段的
 *    `sessionId` 压到那个 client 的账上，服务器中途发回来的 `elicitation/create` 靠它找到该问哪一段
 *    会话。把这一次调用包进 {@link withElicitationSession} 是这两把工具的事 —— 账开在连接那一层
 *    （一条连接被多段会话共用，见 `McpConnections.ts` 文件头第 1 条），只有发起请求的这一处知道
 *    这一回是谁在飞。
 *
 * 两处「照旧版」值得单独说：
 *
 * - **`load_mcp` 自己占 `tools` 维一个名字**：技能那片定的口径（`skills/SkillSource.ts:11-17`）——
 *   被禁的服务器不进它的枚举是一件事，「连这把工具也不给」是另一件事，客户端写
 *   `deny: {tools: ["load_mcp"]}` 要的正是后者。所以工具在不在看这个名字放行没有，与「放了几台」无关。
 *   `call_mcp_tool` 与 `read_mcp_resource` 同一条：五把各自一个名字，能分别被禁。
 * - **`call_mcp_tool` / `read_mcp_resource` （以及任务那两把）的白名单是那份放行名单**（旧版
 *   `:396-400`、`:494-496`）：连接表是根上共用的，只按「是不是连着」判，会让一段会话连上的服务器
 *   对另一段会话敞开。
 */
import type { AgentNS, ModelDeclaration, Tool, ToolCallContext } from "@ai-zen/agents-core";
import type { TaskOutcome, ToolDeclaration } from "@modelcontextprotocol/ext-tasks/client";

import type { App } from "../../app/App.js";
import { describe } from "../../app/document.js";
import { type ConfigEndpoint, endpointOf } from "../../config/Config.js";
import { imageSectionOf } from "../../asset/records.js";
import { guardOutput, headTailPreview, type GuardDumpFile } from "../builtin-tools/outputGuard.js";
import { Mcp } from "./Mcp.js";
import { withElicitationSession } from "./McpElicitation.js";
import type { McpConnections, McpServerManifest } from "./McpConnections.js";
import { CANCEL_MCP_TASK_TOOL, GET_MCP_TASK_RESULT_TOOL } from "./McpTaskNotice.js";
import type { McpConnectable } from "./records.js";

/** `load_mcp`：把一台服务器的清单加载进上下文 */
export const LOAD_MCP_TOOL = "load_mcp";

/** `call_mcp_tool`：调一台服务器上的工具 */
export const CALL_MCP_TOOL = "call_mcp_tool";

/** `read_mcp_resource`：读一台服务器上的一个资源（旧版 `mcpTools.ts:496` 的同一个名字） */
export const READ_MCP_RESOURCE_TOOL = "read_mcp_resource";

/** 枚举为空时写在参数说明里的一句（旧版 `mcpTools.ts:20` 原文） */
const EMPTY_HINT = "(No MCP servers available, ask the user to add one)";

/**
 * 本域从根上拿的那几格：上限、素材域（媒体字节落在这儿），以及模块容器（连接表从它那儿取）。
 * 三格都是「用时现取」的对象本身，不是它们的快照。
 *
 * 没有 `mcp` 这一格：`App` 不为哪个模块开字段（`TRD.md` §9 末句），连接表按名字取（{@link connectionsOf}）。
 */
export type McpToolDeps = Pick<App, "config" | "settings" | "assets" | "module" | "clock">;

/**
 * 本模块那一份连接表（`app.mcp` 的 `connections`）：**每次用的时候从根上现取**，不抄进工具实例。
 *
 * 装配一次造一把工具，工具活多久不确定，而连接是「按目录一次」的 —— 抄一份进构造参数就有第二份真话，
 * 配置改了、连接断了都不同步（`McpConnections.ts` 文件头最后一段）。取不到只可能是装配错了
 * （工具是这一模块的，服务不在就是说这一颗没装上），`Mcp.of` 会报出来而不是交回 `undefined`。
 */
function connectionsOf(deps: McpToolDeps): McpConnections {
  return Mcp.of(deps).connections;
}

/**
 * `load_mcp`：连上指定的那台服务器，交回它暴露的工具 / 资源 / 技能清单。
 *
 * 枚举与描述来自**候选名单**（`mcps` 维放行过的那些服务器名），这是声明的一部分：`parameters`
 * 是只读的一格，装配那一刻定下来就定了（每次装配造一把新的，所以不跨会话）。清单与连接都不在这里：
 * 每次调用现问连接表，连接没连着就现连。
 */
export class LoadMcpTool implements Tool {
  readonly name = LOAD_MCP_TOOL;
  readonly description =
    "Connect to the specified MCP server and get the list of tools, resources and skills it exposes. Pass include_manifest=false to only establish the connection without returning the manifest (useful when the manifest is already in context).";
  readonly parameters: AgentNS.ToolParameters;

  constructor(
    private readonly deps: McpToolDeps,
    /** 这个装配放行过的那几台（`mcps` 维）：枚举、白名单、以及参数说明里那几行都按它 */
    private readonly servers: readonly McpConnectable[],
  ) {
    this.parameters = loadParameters(servers);
  }

  async call(input: unknown, ctx: ToolCallContext): Promise<string> {
    const args =
      input === null || typeof input !== "object" ? {} : (input as Record<string, unknown>);
    const serverName = typeof args.server === "string" ? args.server : "";
    const config = this.servers.find((server) => server.id === serverName);
    // 白名单先判：不在这个装配放行过的名单里，就算盘上配着也不认（旧版 `:414-418`）
    if (config === undefined) return `❌ MCP server "${serverName}" is not configured`;

    // 披露开关：默认交回完整清单；显式传 false 时只建立连接、只交回摘要
    const includeManifest = args.include_manifest !== false;

    // 清单与连接都是现取的：连着就续期复用，没连着就现连（旧版 `:88-100`）
    let manifest = connectionsOf(this.deps).manifestOf(ctx.cwd, serverName);
    if (manifest !== undefined) {
      connectionsOf(this.deps).touch(ctx.cwd, serverName);
    } else {
      try {
        manifest = await connectionsOf(this.deps).connect(ctx.cwd, config);
      } catch (cause) {
        return `Failed to connect to "${serverName}": ${describe(cause)}`;
      }
    }

    // 静默模式：只回吐摘要（清单仍留在连接表里，供 `call_mcp_tool` 使用）
    if (!includeManifest) {
      return JSON.stringify({
        server: serverName,
        connected: true,
        tools: manifest.tools.length,
        resources: manifest.resources.length,
        skills: manifest.skills.length,
      });
    }

    return JSON.stringify({
      tools: manifest.tools,
      resources: manifest.resources,
      // 没声明技能的服务器就不占地儿（空数组只会让模型多读一行）
      ...(manifest.skills.length > 0 ? { skills: manifest.skills } : {}),
    });
  }
}

/**
 * `load_mcp` 的参数表（旧版 `mcpTools.ts:41-80` 的同一份）。
 *
 * 有候选项时给枚举；一台都没有时退化成自由文本，并在描述里说清这件事 —— 「没有可连的服务器」
 * 与「你想连的那台没被放行」在模型那儿是两句不同的话。
 */
function loadParameters(servers: readonly McpConnectable[]): AgentNS.ToolParameters {
  const description =
    servers.length === 0
      ? `MCP server name ${EMPTY_HINT}`
      : (() => {
          const lines = servers
            .map((server) => `  - ${server.id}: ${server.description ?? "No description"}`)
            .join("\n");
          return `MCP server name\n\nAvailable MCP servers:\n${lines}`;
        })();

  return {
    type: "object",
    properties: {
      server: {
        type: "string",
        description,
        ...(servers.length === 0 ? {} : { enum: servers.map((server) => server.id) }),
      },
      include_manifest: {
        type: ["boolean", "null"],
        description:
          "Whether to return the server's full capability manifest (tools and resources). null means true. If the manifest is already in your context (for example it was loaded earlier in this session but the connection was dropped after a process restart), set it to false to only establish the connection and return a summary, saving context tokens",
        default: true,
      },
    },
    required: ["server", "include_manifest"],
    additionalProperties: false,
  };
}

/**
 * `call_mcp_tool`：调一台已经连上的服务器上的一把工具。
 *
 * 返回形态（旧版 `:456-484` 的同一份）：只有文本 → 一句字符串；带媒体 → 内容块数组，
 * 按 MCP content 的原始顺序（文本块可能夹在中间）。
 */
export class CallMcpTool implements Tool {
  readonly name = CALL_MCP_TOOL;
  readonly description =
    "Call a tool exposed by a connected MCP server. " +
    'The same tool can be called directly as "mcp__<server>__<tool>", with the tool\'s own ' +
    "arguments instead of this tool's parameters: that call and this one are the same. " +
    "Large text output is written to disk and only a head/tail preview is returned; images, " +
    "audio and other media are preserved: an image is stored as an asset of this machine and " +
    "reaches the model as a file_id block when the endpoint supports the Files API (uploaded " +
    "once, when the asset is stored) or inlined as base64 otherwise; other media is inlined as base64.";
  readonly parameters: AgentNS.ToolParameters = {
    type: "object",
    properties: {
      server: { type: "string", description: "MCP server name" },
      tool: { type: "string", description: "Tool name" },
      arguments: {
        type: "string",
        description:
          'Tool arguments as a JSON object string, e.g. "{\\"path\\":\\"/tmp\\"}". ' +
          'Pass "{}" when the tool takes no arguments.',
      },
    },
    required: ["server", "tool", "arguments"],
    additionalProperties: false,
  };
  /** 它把媒体字节落进素材域：那一格不在的宿主上，这把工具装了也跑不动（`view_image` 同一条） */
  readonly requires = "assets";

  /** 权限白名单：这个装配放行过的那几台（连接表是根上共用的，不能只按「连着没有」判） */
  private readonly allowed: ReadonlySet<string>;
  private readonly allowList: string;

  constructor(
    private readonly deps: McpToolDeps,
    servers: readonly string[],
  ) {
    this.allowed = new Set(servers);
    this.allowList = servers.join(", ") || "(none)";
  }

  async call(input: unknown, ctx: ToolCallContext): Promise<AgentNS.ToolResult> {
    const args =
      input === null || typeof input !== "object" ? {} : (input as Record<string, unknown>);
    const serverName = typeof args.server === "string" ? args.server : "";
    if (!this.allowed.has(serverName)) {
      return `❌ MCP server "${serverName}" is not available here. Available servers: ${this.allowList}`;
    }

    if (connectionsOf(this.deps).state(ctx.cwd, serverName) !== "connected") {
      return `Call load_mcp to connect "${serverName}" first`;
    }
    // 客户端每次现取：连接可能刚好断了、也可能被超时收走了
    const client = connectionsOf(this.deps).clientOf(ctx.cwd, serverName);
    if (client === undefined) return `MCP server "${serverName}" client is not available`;

    const toolName = typeof args.tool === "string" ? args.tool : "";
    const toolArguments = parseToolArguments(args.arguments);
    if (typeof toolArguments === "string") return toolArguments;

    try {
      connectionsOf(this.deps).touch(ctx.cwd, serverName);
      const media = mediaOf(ctx, this.deps);
      const bridge = connectionsOf(this.deps).taskBridgeOf(ctx.cwd, serverName);
      // 这一段会话压在账上：服务器中途要人填表时，表挂在它名下（`McpElicitation.ts`）。
      // `ctx.sessionId` 是空的（一次性执行体、被派出去的子 Agent）时压的是一个空格 —— 于是那张表
      // 回「取消」：那一次调用里没有人能填表，不许把它记到同时飞着的另一段会话头上
      return await withElicitationSession(client, ctx.sessionId, async () => {
        // 桥建不起来（这一条连接担不起任务，见 `McpConnections.taskBridgeOf`）：照旧一次调用，
        // 服务器把结果当场交回来 —— 慢调用会卡住会话，但这台服务器的工具至少还能用
        if (bridge === undefined) {
          const result = await client.callTool(
            { name: toolName, arguments: toolArguments },
            { signal: ctx.signal },
          );
          return await callResultToContent(result, this.deps, media);
        }

        // 用不用任务不在这里说：这里只按工具声明的那一档提个偏好，最终由服务器在应答里定
        const call = await bridge.call({
          tool: toolName,
          args: toolArguments,
          ...declarationOf(connectionsOf(this.deps).manifestOf(ctx.cwd, serverName), toolName),
          ...(ctx.sessionId === undefined ? {} : { sessionId: ctx.sessionId }),
          ...(ctx.signal === undefined ? {} : { signal: ctx.signal }),
        });
        if (call.kind === "task") return taskHandleText(serverName, call.taskId);
        return await outcomeToContent(call.outcome, this.deps, media);
      });
    } catch (cause) {
      return `❌ Failed to call "${toolName}": ${describe(cause)}`;
    }
  }
}

/**
 * `get_mcp_task_result`：按任务 id 取回结果（旧版 `mcpTools.ts:620-673` 的同一份）。
 *
 * 结果原样交给模型：服务器存下来的就是一次工具调用的结果，与 `call_mcp_tool` 走同一套媒体映射
 * 与输出保护（见 {@link callResultToContent}）。任务还没跑完时这里会等它跑完 —— 这条工具就是
 * 「去拿结果」，没有第二种语义。
 */
export class GetMcpTaskResultTool implements Tool {
  readonly name = GET_MCP_TASK_RESULT_TOOL;
  readonly description =
    "Get the result of an MCP task by task id. The result is handed back as it is (text and " +
    "media, with the same output protection: large text is written to disk and only a head/tail " +
    "preview is returned; images and other media are never dropped). Use it when the session was " +
    "told that the task ended; if the task has not finished yet the call waits for it.";
  readonly parameters: AgentNS.ToolParameters = {
    type: "object",
    properties: {
      server: { type: "string", description: "MCP server name" },
      task_id: {
        type: "string",
        description: "Task id returned when the task was started",
      },
    },
    required: ["server", "task_id"],
    additionalProperties: false,
  };
  /** 结果里的媒体也走素材域：与 `call_mcp_tool` 同一档 */
  readonly requires = "assets";

  /** 权限白名单：与 `call_mcp_tool` 同一口径 */
  private readonly allowed: ReadonlySet<string>;
  private readonly allowList: string;

  constructor(
    private readonly deps: McpToolDeps,
    servers: readonly string[],
  ) {
    this.allowed = new Set(servers);
    this.allowList = servers.join(", ") || "(none)";
  }

  async call(input: unknown, ctx: ToolCallContext): Promise<AgentNS.ToolResult> {
    const args =
      input === null || typeof input !== "object" ? {} : (input as Record<string, unknown>);
    const serverName = typeof args.server === "string" ? args.server : "";
    if (!this.allowed.has(serverName)) {
      return `❌ MCP server "${serverName}" is not available here. Available servers: ${this.allowList}`;
    }
    if (connectionsOf(this.deps).state(ctx.cwd, serverName) !== "connected") {
      return `Call load_mcp to connect "${serverName}" first`;
    }
    const bridge = connectionsOf(this.deps).taskBridgeOf(ctx.cwd, serverName);
    if (bridge === undefined) return `MCP server "${serverName}" client is not available`;

    const taskId = String(args.task_id ?? "");
    try {
      connectionsOf(this.deps).touch(ctx.cwd, serverName);
      const outcome = await bridge.getResult(taskId);
      return await outcomeToContent(outcome, this.deps, mediaOf(ctx, this.deps));
    } catch (cause) {
      return `❌ Failed to get the result of task "${taskId}" on "${serverName}": ${describe(cause)}`;
    }
  }
}

/**
 * `cancel_mcp_task`：让服务器停掉一个已经发起的任务（旧版 `mcpTools.ts:675-720` 的同一份）。
 *
 * 取消能不能成由服务器说了算，发出去之后终态通知照旧会到；这里只把「已经发出去」这件事回给模型，
 * 不假装已经停下来了。
 */
export class CancelMcpTaskTool implements Tool {
  readonly name = CANCEL_MCP_TASK_TOOL;
  readonly description =
    "Cancel a running MCP task by task id. The server decides whether it can stop; a task " +
    "that already ended cannot be cancelled and the call fails with the reason it gives.";
  readonly parameters: AgentNS.ToolParameters = {
    type: "object",
    properties: {
      server: { type: "string", description: "MCP server name" },
      task_id: {
        type: "string",
        description: "Task id returned when the task was started",
      },
    },
    required: ["server", "task_id"],
    additionalProperties: false,
  };

  /** 权限白名单：与 `call_mcp_tool` 同一口径 */
  private readonly allowed: ReadonlySet<string>;
  private readonly allowList: string;

  constructor(
    private readonly deps: McpToolDeps,
    servers: readonly string[],
  ) {
    this.allowed = new Set(servers);
    this.allowList = servers.join(", ") || "(none)";
  }

  async call(input: unknown, ctx: ToolCallContext): Promise<AgentNS.ToolResult> {
    const args =
      input === null || typeof input !== "object" ? {} : (input as Record<string, unknown>);
    const serverName = typeof args.server === "string" ? args.server : "";
    if (!this.allowed.has(serverName)) {
      return `❌ MCP server "${serverName}" is not available here. Available servers: ${this.allowList}`;
    }
    if (connectionsOf(this.deps).state(ctx.cwd, serverName) !== "connected") {
      return `Call load_mcp to connect "${serverName}" first`;
    }
    const bridge = connectionsOf(this.deps).taskBridgeOf(ctx.cwd, serverName);
    if (bridge === undefined) return `MCP server "${serverName}" client is not available`;

    const taskId = String(args.task_id ?? "");
    try {
      connectionsOf(this.deps).touch(ctx.cwd, serverName);
      await bridge.cancel(taskId);
      return JSON.stringify({ taskId, cancelled: true });
    } catch (cause) {
      return `❌ Failed to cancel task "${taskId}" on "${serverName}": ${describe(cause)}`;
    }
  }
}

/**
 * 把一个工具在清单里声明的那一档交成扩展包认的形状（旧版 `mcpTools.ts:560-585` 的同一份）。
 *
 * 清单来自 `tools/list`，所以这里问的和服务器说的是同一件事，不必再发一次请求。清单里找不到这把
 * 工具（服务器在两次 `tools/list` 之间加了它）就不给声明：包里没有声明时一律走「当场结果」那一条，
 * 也就是没有任务 —— 这比凭工具名猜一档诚实。
 */
function declarationOf(
  manifest: McpServerManifest | undefined,
  tool: string,
): { declaration?: ToolDeclaration } {
  const found = manifest?.tools.find((item) => item.name === tool);
  if (found === undefined) return {};
  return {
    declaration: {
      name: found.name,
      ...(found.description === "" ? {} : { description: found.description }),
      inputSchema: found.inputSchema as ToolDeclaration["inputSchema"],
      ...(found.execution?.taskSupport === undefined
        ? {}
        : { taskSupport: found.execution.taskSupport }),
    },
  };
}

/**
 * 拿到任务句柄时回给模型的那段话（旧版 `mcpTools.ts:587-604` 的同一份）。
 *
 * 三件事要一次说全，缺一件模型就会在这里等一个不会自己回来的结果：这是个任务而不是结果、任务
 * id 是什么、结果要自己拿哪一条工具去取（带齐两个参数的形状）。最后一句说清终态到了会有话过来，
 * 那正是「不用在这儿等」的理由。
 */
function taskHandleText(server: string, taskId: string): string {
  return JSON.stringify({
    task: true,
    taskId,
    hint:
      `This is a TASK, not a result: the server accepted the call and is working on it. ` +
      `Nothing comes back through this call. Get the result with ${GET_MCP_TASK_RESULT_TOOL} ` +
      `and the arguments {"server":"${server}","task_id":"${taskId}"}; ` +
      `give it up with ${CANCEL_MCP_TASK_TOOL} and the same two. ` +
      `When the task ends (completed / failed / cancelled) a message about it arrives in this session.`,
  });
}

/**
 * 任务的一份终态 → 交给模型的内容（旧版 `mcpTools.ts:606-616` 的同一份）。
 *
 * `completed` 那一支与 `call_mcp_tool` 当场拿到的结果走同一个函数：同一份结果不该因为它是「过一会儿
 * 取回来的」而换成另一种形状、另一套媒体映射、另一条输出保护。
 */
async function outcomeToContent(
  outcome: TaskOutcome<unknown>,
  deps: McpToolDeps,
  media: MediaContext,
): Promise<AgentNS.ToolResult> {
  if (outcome.status === "completed") return await callResultToContent(outcome.result, deps, media);
  if (outcome.status === "cancelled") return `❌ The task was cancelled`;
  return `❌ The task failed: ${outcome.error.message}`;
}

/**
 * `read_mcp_resource`：读一台已经连上的服务器上的一个资源（旧版 `mcpTools.ts:492-560` 的同一份）。
 *
 * 与 `load_mcp` 是一套：清单里列出的资源与技能，读它们的就是这一把。没有它，清单披露的就是模型
 * 读不到的东西。
 *
 * 形状差异都在 `resourceSection()` 里：资源那边是 `{uri, mimeType?, text}` 或 `{uri, mimeType?,
 * blob}`，**没有 `type` 判别字段**。收尾与 `call_mcp_tool` 同一条：只有文本 → 一句字符串；带媒体
 * → 内容块数组；超限 → 落盘 `result.txt` + 头尾预览（只是落盘目录按这把工具命名）。
 *
 * 权限与连接口径也照旧版：白名单按这个装配放行过的那几台判（连接表是根上共用的），服务器没连着
 * 就回「先 `load_mcp` 连」—— 这一把自己不连，连是 `load_mcp` 的事。
 */
export class ReadMcpResourceTool implements Tool {
  readonly name = READ_MCP_RESOURCE_TOOL;
  readonly description =
    "Read a resource (document, data, image, or a skill's SKILL.md and its files) from a connected MCP server. Text is returned as-is; an image is stored as an asset of this machine and reaches the model as a file_id block when the endpoint supports the Files API (uploaded once, when the asset is stored) or inlined as base64 otherwise; other media is inlined as base64, and nothing is dropped.";
  readonly parameters: AgentNS.ToolParameters = {
    type: "object",
    properties: {
      server: { type: "string", description: "MCP server name" },
      uri: { type: "string", description: "Resource URI" },
    },
    required: ["server", "uri"],
    additionalProperties: false,
  };
  /** 资源里的 blob 走媒体那一支（图片进素材域）：与 `call_mcp_tool` 同一档 */
  readonly requires = "assets";

  /** 权限白名单：与 `call_mcp_tool` 同一口径（连接表是根上共用的，不能只按「连着没有」判） */
  private readonly allowed: ReadonlySet<string>;
  private readonly allowList: string;

  constructor(
    private readonly deps: McpToolDeps,
    servers: readonly string[],
  ) {
    this.allowed = new Set(servers);
    this.allowList = servers.join(", ") || "(none)";
  }

  async call(input: unknown, ctx: ToolCallContext): Promise<AgentNS.ToolResult> {
    const args =
      input === null || typeof input !== "object" ? {} : (input as Record<string, unknown>);
    const serverName = typeof args.server === "string" ? args.server : "";
    if (!this.allowed.has(serverName)) {
      return `❌ MCP server "${serverName}" is not available here. Available servers: ${this.allowList}`;
    }

    if (connectionsOf(this.deps).state(ctx.cwd, serverName) !== "connected") {
      return `Call load_mcp to connect "${serverName}" first`;
    }
    const client = connectionsOf(this.deps).clientOf(ctx.cwd, serverName);
    if (client === undefined) return `MCP server "${serverName}" client is not available`;

    const uri = typeof args.uri === "string" ? args.uri : "";

    try {
      connectionsOf(this.deps).touch(ctx.cwd, serverName);
      // 同一次调用名下有这一段的会话：服务器在这一次读的中途要人填表，那张表挂在它名下
      const result = await withElicitationSession(client, ctx.sessionId, () =>
        client.readResource({ uri }, { signal: ctx.signal }),
      );

      const contents: readonly unknown[] = result?.contents ?? [];
      const media = mediaOf(ctx, this.deps);
      // 与 `call_mcp_tool` 同一套映射：文本归一为 `text` 块，媒体按素材域 / 内联那一支处置
      const sections = await Promise.all(
        contents.map((item) => resourceSection(item, this.deps, media)),
      );
      return await contentOf(READ_MCP_RESOURCE_TOOL, sections, result, media);
    } catch (cause) {
      return `❌ Failed to read resource "${uri}": ${describe(cause)}`;
    }
  }
}

/**
 * MCP 的一次 `tools/call` 结果 → 回给模型的内容。
 *
 * 两条路共用它：当场回结果的那一次，与任务跑完之后 `get_mcp_task_result` 取回来的那一份（旧版
 * `mcpTools.ts:606-616` 的 `outcomeToContent` 也是这么分派的）。同一份结果不因为晚到了几轮就换一种
 * 形状、另一套媒体映射、另一条输出保护。
 */
async function callResultToContent(
  raw: unknown,
  deps: McpToolDeps,
  media: MediaContext,
): Promise<AgentNS.ToolResult> {
  const contents = (raw as { content?: unknown[] } | null)?.content ?? [];
  // `Promise.all` 保序：文本与媒体的相对位置不变
  const sections = await Promise.all(contents.map((block) => toMessageSection(block, deps, media)));
  return await contentOf(CALL_MCP_TOOL, sections, raw, media);
}

/**
 * 媒体转换要的那三件事：这个模型收不收图、当前端点、这一段会话的标识。
 *
 * `endpoint` 是**当前端点**（`ctx.agent.model.endpointId` → 配置里那一台，含 `capabilities.filesApi`）：
 * 它给 `Assets.put` 用来决定「这一张落地时传不传」。`undefined` = 此刻不知道端点 —— 不猜一台，素材
 * 照样落域，只是不传、不记，出网内联（`Assets.put` 那个判据）。
 */
interface MediaContext {
  readonly model: ModelDeclaration | undefined;
  readonly endpoint: ConfigEndpoint | undefined;
  readonly providerSessionId: string | undefined;
  /**
   * 这一次调用回给模型的正文上限（字符数）：按**调用所在那个目录**那一层读（`TRD.md` §18：项目 → 数据根
   * → 默认）。一趟调用只读一次，同一次里的两块文本用的是同一个数
   */
  readonly limit: number;
}

/** 当前这次调用该按哪个模型、哪台端点处理媒体（`ctx.agent.model` 与配置现读，不抄进工具实例） */
function mediaOf(ctx: ToolCallContext, deps: McpToolDeps): MediaContext {
  return {
    model: ctx.agent?.model?.declaration,
    // 判据只有一处（`config/Config.ts` 的 `endpointOf`）：不给、或者配置里没有那一台，就是不知道
    endpoint: endpointOf(deps.config, ctx.agent?.model?.endpointId),
    providerSessionId: ctx.sessionId,
    // 上限按调用所在那个目录那一层合成：一个项目把自己那一格调大，不影响同一台宿主上的另一个项目
    limit: deps.settings.scoped({ cwd: ctx.cwd }).maxToolOutput,
  };
}

/** MIME → 文件名后缀（仅用于给那一份字节一个好名字） */
const EXT_BY_MIME: Readonly<Record<string, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "audio/wav": "wav",
  "audio/mpeg": "mp3",
  "application/pdf": "pdf",
};

/**
 * MCP 的一块字节（base64 字符串）→ 本仓的内容块。
 *
 * 图片：模型看得见图就进素材域、回一个本机素材块（历史里只有 `assetId`，出网那一刻才由方言换成
 * `file_id` 或 base64）；模型看不见图就退化为一句文本提示（旧版 `content-blocks.ts:294-303`）——
 * 非视觉模型收到 `image_url` 会 4xx，那一张图不如换一句话。
 *
 * 非图片：没有对应的本机块，按旧版那一支内联成 `file` 块（`{type:"file", file_data:data-url}`）。
 * 转换失败不丢块：退化为一条文本说明，一次工具调用不该因为媒体问题整条失败。
 */
async function mediaSection(
  data: string,
  mime: string,
  deps: McpToolDeps,
  media: MediaContext,
): Promise<AgentNS.MessageContentSection> {
  const extension = EXT_BY_MIME[mime] ?? "bin";
  const filename = `mcp-media-${deps.clock.now()}.${extension}`;

  if (!mime.startsWith("image/")) {
    return { type: "file", file_data: `data:${mime};base64,${data}`, filename };
  }

  const acceptsImages = media.model?.input.includes("image") ?? true;
  if (!acceptsImages) {
    return {
      type: "text",
      text: `[Image] ${filename} (the current model does not support image input; use a vision-capable model to view it)`,
    };
  }

  try {
    const row = await deps.assets.put(base64Bytes(data), {
      mime,
      name: filename,
      // 当前端点与这一段会话的标识：这一张图落地的同一步就把上传做完（端点认 Files API 时）
      ...(media.endpoint === undefined ? {} : { endpoint: media.endpoint }),
      ...(media.providerSessionId === undefined
        ? {}
        : { providerSessionId: media.providerSessionId }),
    });
    return imageSectionOf(row);
  } catch (cause) {
    return { type: "text", text: `[media] Failed to convert (${mime}): ${describe(cause)}` };
  }
}

/**
 * `readResource` 那条路的 contents → 内容块。
 *
 * 形状不一样：`callTool` 的 content 块带 `type` 判别字段，而资源那边是
 * `{ uri, mimeType?, text }` 或 `{ uri, mimeType?, blob }` —— 没有 `type`。
 * 直接复用 `toMessageSection` 的话，文本资源会掉进 default 分支被 JSON 化（旧版实测踩过）。
 */
async function resourceSection(
  item: unknown,
  deps: McpToolDeps,
  media: MediaContext,
): Promise<AgentNS.MessageContentSection> {
  const block = (item ?? {}) as { text?: unknown; blob?: unknown; mimeType?: unknown };
  if (typeof block.text === "string") return { type: "text", text: block.text };
  if (typeof block.blob === "string") {
    return await mediaSection(
      block.blob,
      typeof block.mimeType === "string" ? block.mimeType : "application/octet-stream",
      deps,
      media,
    );
  }
  return { type: "text", text: JSON.stringify(item) };
}

/**
 * MCP content 块 → 本仓内容块。
 *
 * 文本类（text / resource.text / resource_link / 未知类型）归一为 `text` 块，由调用方拼成正文之后
 * 进输出保护；媒体类（image / audio / resource.blob）经 `mediaSection()`。图片不进字符开关门，
 * 也不丢弃 —— 一条上限管不动一张图。
 */
async function toMessageSection(
  block: unknown,
  deps: McpToolDeps,
  media: MediaContext,
): Promise<AgentNS.MessageContentSection> {
  const content = (block ?? {}) as {
    type?: string;
    data?: unknown;
    mimeType?: unknown;
    resource?: unknown;
    name?: unknown;
    uri?: unknown;
    text?: unknown;
  };
  switch (content.type) {
    case "image":
      return await mediaSection(
        typeof content.data === "string" ? content.data : "",
        typeof content.mimeType === "string" ? content.mimeType : "image/png",
        deps,
        media,
      );

    case "audio":
      // 本仓没有独立的音频块，以 `file` 块承载
      return await mediaSection(
        typeof content.data === "string" ? content.data : "",
        typeof content.mimeType === "string" ? content.mimeType : "audio/wav",
        deps,
        media,
      );

    case "resource":
      return await resourceSection(content.resource, deps, media);

    case "resource_link": {
      const parts = [content.name, content.uri, content.mimeType].filter(
        (part): part is string => typeof part === "string" && part !== "",
      );
      return { type: "text", text: `[resource_link] ${parts.join(" · ")}` };
    }

    case "text":
      return { type: "text", text: typeof content.text === "string" ? content.text : "" };

    default:
      // 未知类型（如 tool_use）退化为 JSON 文本，仍受输出保护
      return { type: "text", text: JSON.stringify(block) };
  }
}

/** 一次 `call_mcp_tool` / `read_mcp_resource` 的输出保护入参 */
interface McpCallOutput {
  /** 按 MCP content 原始顺序映射后的内容块（文本与媒体的相对位置完整保留） */
  readonly sections: readonly AgentNS.MessageContentSection[];
  /** 全部文本块拼接结果，仅用于落盘与头尾预览 */
  readonly fullText: string;
  /** 文本总字符数（不含媒体） */
  readonly chars: number;
  /** MCP 是否以 `isError` 应答 */
  readonly isError: boolean;
}

/**
 * 文本输出保护（保序，旧版 `:262-311` 的同一份）：
 *
 * - 未超限：原样交回映射后的块数组，不重排、不合并、不丢块；纯文本时退化为一个字符串。
 * - 超限：全部文本落盘为 `result.txt`，只保留一个警告文本块占据原首个文本块的位置，其余文本块
 *   丢弃（内容已落盘），媒体块原位不动 —— 文本夹在中间时，媒体与位置的对应关系也不会乱。
 *
 * 判定用全部文本的字符总数：不能逐块判，否则 N 段各 3 万字符都不超限、合起来却能灌爆。
 * 落盘只写文本正文，不写原始结果 —— 后者可能含 image 的 base64，落盘等于把几 MB 二进制再抄一遍。
 */
async function protectCallOutput(
  tool: string,
  output: McpCallOutput,
  limit: number,
): Promise<AgentNS.ToolResult> {
  const { sections, fullText, chars, isError } = output;

  const guarded = await guardOutput({
    // 落盘目录按工具名分开：同一个上限口径，两种调用各自一个目录
    tool,
    content: output,
    isOverLimit: (value) => value.chars > limit,
    dump: (_dir, value): readonly GuardDumpFile[] => [
      { name: "result.txt", content: value.fullText },
    ],
    buildWarning: (ctx) => {
      const preview = headTailPreview(fullText);
      return JSON.stringify({
        outputTooLarge: true,
        ...(isError ? { isError: true } : {}),
        warning:
          `Text output too large: ${chars} characters, exceeding the limit of ${limit} characters. ` +
          `The full text has been written to disk (result.txt); use read to page through it.`,
        files: ctx.files,
        chars,
        ...preview,
      });
    },
  });

  // 超限：警告占据首个文本块的位置，其余文本块合并到它身上（内容已落盘），媒体原位
  if (typeof guarded === "string") {
    const collapsed: AgentNS.MessageContentSection[] = [];
    let placed = false;
    for (const section of sections) {
      if (section.type === "text") {
        if (!placed) {
          collapsed.push({ type: "text", text: guarded });
          placed = true;
        }
        continue;
      }
      collapsed.push(section);
    }
    // 仅一个文本块（无媒体）：退化为字符串
    return collapsed.length === 1 && collapsed[0].type === "text" ? collapsed[0].text : collapsed;
  }

  // 未超限：无媒体 → 纯字符串；有媒体 → 原序块数组
  const hasMedia = sections.some((section) => section.type !== "text");
  if (!hasMedia) return isError ? `❌ Tool execution failed:\n${fullText}` : fullText;
  return isError ? [{ type: "text", text: "❌ Tool execution failed:" }, ...sections] : sections;
}

/**
 * 一批已映射好的内容块 → 回给模型的内容：没有内容时退回原始 JSON，否则把文本拼一份送进输出保护
 * （判定用全部文本的字符总数，所以拼接在这里）。
 *
 * `read_mcp_resource` 与 `call_mcp_tool` 共用它（旧版 `mcpTools.ts:340`）：两条路拿到的块形状不同
 * （资源那边没有 `type` 判别字段），拼起来之后的收尾是一样的。`tool` 只用于落盘目录命名。
 */
async function contentOf(
  tool: string,
  sections: readonly AgentNS.MessageContentSection[],
  raw: unknown,
  media: MediaContext,
): Promise<AgentNS.ToolResult> {
  const isError = Boolean((raw as { isError?: boolean } | null)?.isError);

  if (sections.length === 0) {
    const json = JSON.stringify(raw);
    return await protectCallOutput(
      tool,
      {
        sections: [{ type: "text", text: json }],
        fullText: json,
        chars: json.length,
        isError,
      },
      media.limit,
    );
  }

  const textSections = sections.filter(
    (section): section is AgentNS.TextContentSection => section.type === "text",
  );
  const fullText = textSections.map((section) => section.text).join("\n");
  const chars = textSections.reduce((total, section) => total + section.text.length, 0);

  return await protectCallOutput(tool, { sections, fullText, chars, isError }, media.limit);
}

/**
 * 模型给的 `arguments` → 交出去的参数对象（旧版 `:371-392` 的同一份）。
 *
 * 严格模式里没法声明「任意键的对象」（每一层对象都要求 `additionalProperties: false`），
 * 所以 MCP 这套参数的入口是一串 JSON 文本，这里把它解开。解不开就把原因交回给模型，
 * 而不是把坏 JSON 或空对象转给服务器 —— 后者会让模型以为工具真的收不到参数。
 */
function parseToolArguments(raw: unknown): Record<string, unknown> | string {
  if (raw === undefined || raw === null || raw === "") return {};
  // 兼容旧形状：早期是对象，用户自己拼出来的历史里可能还留着
  if (typeof raw === "object") return raw as Record<string, unknown>;
  if (typeof raw !== "string") {
    return `❌ call_mcp_tool: arguments must be a JSON object string, got: ${JSON.stringify(raw)}`;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (cause) {
    return (
      `❌ call_mcp_tool: arguments is not valid JSON (${describe(cause)}); ` +
      `expected a JSON object string such as {"key":"value"}`
    );
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return `❌ call_mcp_tool: arguments must be a JSON object string, got: ${raw}`;
  }
  return parsed as Record<string, unknown>;
}

/** base64 → 字节；解不开的那一份交给 `mediaSection` 的 try 收成一句说明，不在这里抛 */
function base64Bytes(data: string): Uint8Array {
  return new Uint8Array(Buffer.from(data, "base64"));
}
