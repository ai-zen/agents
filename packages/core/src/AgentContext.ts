import { AgentNS } from "./AgentNS.js";
import type { ChatParams, Model } from "./Model.js";
import { PickRequired } from "./Common.js";
import { Tool, type ToolDeclaration } from "./Tool.js";
// 只进类型：`Agent` 继承下面那个 `AgentContext`，运行时这条边不存在（`import type` 编译后整行消失）
import type { Agent } from "./Agent.js";
import {
  DEFAULT_ABORTED_TOOL_ROUND_REASON,
  type AbortedToolRoundStrategy,
} from "./AbortedToolRounds.js";
import { type AbortedMessageStrategy } from "./AbortedMessages.js";
import { generateMessageId } from "./Message.js";

/**
 * 模型调用了一个不存在的工具时的上下文（`onUnknownTool` 钩子的入参）。
 *
 * `toolCall` 是原始的那一次调用，不是 `ToolCallContext`：后者的存在前提是「匹配到了一个工具
 * 实现」，而这里恰恰没有。`availableTools` 是这个 agent 当时全部可用的工具 —— 插件靠它判断
 * 「某个工具在不在」（例如 `call_mcp_tool` 是否被权限禁掉），从而决定怎么引导模型。
 *
 * **`agent` 这一格为什么也在**：其余几档钩子的上下文（`LifecycleContext` / `InnerLoopContext` /
 * `OuterLoopContext` / `ToolHookContext`）都带 `agent`，这一档曾经是唯一的例外。插件要按目录问一句
 *（「这个目录配了 MCP 吗」）时，目录在 `agent.cwd` 上；不把 `agent` 递过来的话，插件只能自己另找一条
 * 路拿到同一件事，而那条路与内核读到的那一份迟早不是同一个。
 *
 * 只给 `agent`、不另抄 `cwd` / `sessionId` 两格：那两格本来就是 `agent` 上的字段，抄进来就是同一件事
 * 的第二份形状（§1.1「自取」）—— 两份形状里先被改的那一份会让另一份悄悄地过期。
 */
export interface UnknownToolContext {
  /** 模型发起的那一次工具调用（`function.name` 是它要的、却不存在的那把工具） */
  toolCall: AgentNS.ToolCall;
  /** 当时全部可用的工具（与 `agent.tools` 同源，派发时取值） */
  availableTools: Tool[];
  /** 发起这一次调用的执行体：目录、会话、模型都从它读，不在这里另抄一格 */
  agent: Agent;
}

/**
 * 所有 Agent 的基类，只放构造期就定下来的配置。可变的运行状态全在 `Agent` 里；扩展方式是插件
 * （`Agent.use`）与钩子。
 */
export class AgentContext {
  /**
   * 身份，从外面给。core 只拿它写错误消息与日志，不参与任何逻辑。
   */
  id: string;
  /**
   * 这一段在哪个目录里干活：工具拿到的 `cwd` 就是它。
   * 不给就是进程的当前目录 —— 那是「没绑项目的执行体」的正确读数，不是一个需要报错的缺格。
   */
  cwd: string;
  /** 这一段会话的 id；一次性执行体（与某一段会话无关）没有这一格 */
  sessionId?: string;
  /**
   * 这次用哪个模型。一个 `Model` 实例 = 一个端点 + 一个请求族 + 一个模型名，请求体怎么拼、
   * 流怎么解、错误怎么认都在它那一侧（见 `Model.ts`）。
   */
  model: Model;
  /** 这一次请求的可调参数（封闭语义；厂商键由模型翻译） */
  params: ChatParams;
  messages: AgentNS.Message[];
  /** 能调什么（派发那一刻按名字现查，所以这一格随重装换） */
  tools: Tool[];
  /**
   * **发出去的那一份**工具声明（请求体里 `tools` 那一格用的就是它）：会话开始时定下、此后逐字节不变。
   *
   * 与 `tools` 分开的理由是历史不可篡改：已经发给模型的那一份是前缀的一部分，改动它等于让这一段上下文
   * 从那一格起全部重算；要告知变化，只能往后追加一条消息（那一层在 sdk）。
   *
   * 不传时取 `tools`：会话开头的两份本来就是同一份，那是缺省值不是兑底。
   * 这里会出什么错：拿这一格去派发（它只有声明三格，跑不了），或者发请求时改回 `tools`（一次重装
   * 之后同一段会话前后两次请求的 `tools` 就不一样了）。
   */
  sentTools: ToolDeclaration[];
  /** 工具轮次被中断（或结果不完整）时的归一策略，默认 `fill` */
  abortedToolRoundStrategy: AbortedToolRoundStrategy;
  /** `fill` 策略下，未完成工具结果的填充原因 */
  abortedToolRoundReason: string;
  /**
   * 被中断的 assistant 消息（已输出的内容 / 思考）是否保留，默认 `drop`。
   * 只管不带工具调用的消息；工具轮次由 `abortedToolRoundStrategy` 决定。
   */
  abortedMessageStrategy: AbortedMessageStrategy;
  /**
   * 寿命：常驻还是只用一次（语义见 `AgentNS.AgentLifetime`）。
   *
   * 默认 `resident`：它的能力更大；「跑完即终结」需要显式声明。
   */
  lifetime: AgentNS.AgentLifetime;
  /**
   * 造消息 id 的唯一来源。AgentDefinition 占位、投递时没给 id 的 InboxEntry，都问它。
   *
   * 从外面注入的理由：宿主要让 id 与自己的库对齐（或测试里要可预测）时不必改 core，
   * core 也不需要知道 id 长什么样。
   */
  newMessageId: () => string;

  constructor(options: PickRequired<AgentContext, "model">) {
    if (!options.model) throw new Error("AgentContext must have a model");
    this.model = options.model;
    this.params = options.params ?? {};
    this.lifetime = options.lifetime ?? "resident";
    this.newMessageId = options.newMessageId ?? generateMessageId;
    this.id = options.id ?? this.newMessageId();
    this.cwd = options.cwd ?? process.cwd();
    this.sessionId = options.sessionId;
    this.messages = options.messages ?? [];
    this.tools = options.tools ?? [];
    this.sentTools = options.sentTools ?? this.tools;
    this.abortedToolRoundStrategy = options.abortedToolRoundStrategy ?? "fill";
    this.abortedToolRoundReason =
      options.abortedToolRoundReason ?? DEFAULT_ABORTED_TOOL_ROUND_REASON;
    this.abortedMessageStrategy = options.abortedMessageStrategy ?? "drop";
  }

  append(message: AgentNS.Message) {
    this.messages.push(message);
    return this.messages.at(-1)!;
  }
}
