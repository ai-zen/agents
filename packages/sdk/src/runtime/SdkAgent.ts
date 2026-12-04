import { Agent } from "@ai-zen/agents-core";
import type OpenAI from "openai";
import type {
  AbortedMessageStrategy,
  AbortedToolRoundStrategy,
  AgentNS,
  ChatParams,
  Model,
  Tool,
} from "@ai-zen/agents-core";
import type { AgentDefinition } from "../types/index.js";
import type { Scope } from "../scope/Scope.js";
import { createModel } from "./createModel.js";

// 插件机制在 core：重新导出，SDK 侧 import 来源保持不变。
//
// 钩子的 ctx 类型一并转出：写插件的人要用 `InnerLoopContext` / `ToolHookContext` /
// `OuterLoopContext` / `SubAgentHookContext` 这几个形状，SDK 不另造一套。
export type {
  AgentPlugin,
  InnerLoopContext,
  OuterLoopContext,
  SubAgentHookContext,
  ToolHookContext,
} from "@ai-zen/agents-core";

/**
 * SDK Agent — 继承 Core Agent，携带 SDK 层额外信息。
 *
 * Core Agent 不感知权限、文件系统等业务逻辑；
 * SdkAgent 在 Core Agent 基础上增加了 SDK 层需要的元数据：
 *   - scope：全局 Scope 实例
 *   - definition：Agent 定义（含权限 permissions）。模型解析生效之后的那一份：
 *     会话级覆盖会写进它的 `modelId`（见 `createAgent`），于是「读哪个字段都不会跑偏」。
 *     它没有「档位」这一格：档位是 `resolveModel` 的返回值，宿主会话视图的
 *     `modelSource()` 另有自己的一格。
 *
 * 插件能力（use / init / 钩子分发）继承自 Core Agent，此处不重复实现。
 * 未知工具的 MCP 智能提示由独立插件 `UnknownToolHintPlugin` 提供（调用方显式 use）。
 * 权限统一从 `definition.permissions` 读取。
 */
export class SdkAgent extends Agent {
  /** 全局 Scope 实例 */
  readonly scope: Scope;
  /** Agent 定义（模型解析生效之后的那一份：`modelId` 是**实际在用**的模型） */
  readonly definition: AgentDefinition;

  /** 同端点的裸客户端：辅助小请求（起名、摘要）用它，Agent 自己的请求走 `model` */
  client: OpenAI;

  /** 出网标识：换模型时要带同一个（见构造函数里那一格） */
  private readonly providerSessionId?: string;

  constructor(params: {
    scope: Scope;
    definition: AgentDefinition;
    /** 生效的模型实例（族、方言、声明、客户端都在它身上） */
    model: Model;
    /** 同端点的裸客户端：只给辅助小请求用 */
    client?: OpenAI;
    /** 这一次请求的参数（封闭语义） */
    params?: ChatParams;
    /**
     * 出网标识（一个活 Agent 一个）：换模型时重新建 client 要带上同一个，否则换一次模型
     * 服务方那边就像换了一段上下文，前缀缓存从头攒。
     */
    providerSessionId?: string;
    messages?: AgentNS.Message[];
    tools?: Tool[];
    /** 工具轮次被中断时的归一策略（core 默认 `fill`） */
    abortedToolRoundStrategy?: AbortedToolRoundStrategy;
    /** `fill` 策略下未完成工具结果的填充原因 */
    abortedToolRoundReason?: string;
    /** 被中断的 assistant（内容/思考）是否保留（core 默认 `drop`） */
    abortedMessageStrategy?: AbortedMessageStrategy;
    /**
     * 寿命：常驻（缺省）还是一次性（`AgentNS.AgentLifetime`）。
     *
     * 这一格原样透传给 core —— 它不只是「活多久」，是能力差：一次性 Agent 只吃一次投递、
     * `send` / `runOnce` 才有意义。
     */
    lifetime?: AgentNS.AgentLifetime;
  }) {
    super({
      model: params.model,
      params: params.params,
      messages: params.messages,
      tools: params.tools,
      abortedToolRoundStrategy: params.abortedToolRoundStrategy,
      abortedToolRoundReason: params.abortedToolRoundReason,
      abortedMessageStrategy: params.abortedMessageStrategy,
      lifetime: params.lifetime,
    });
    this.client = params.client ?? (params.model as unknown as { client?: OpenAI }).client!;
    this.scope = params.scope;
    this.definition = params.definition;
    this.providerSessionId = params.providerSessionId;
  }

  /**
   * 就地刷新生效模型：换模型与换思考档位都走它，不杀 Agent。
   *
   * 记忆、排队区、两道开关、正在跑的那一次请求一处都不动：下一次请求从头读 `model` /
   * `params`，所以下一次就按新的走。定义上的 `modelId` 一并改成生效的那个
   * —— 运行期读 `definition.modelId` 的地方（状态栏、上下文阈值）看到的是同一个模型。
   */
  useModel(modelId: string, modelParams?: ChatParams): void {
    const { model, params, client } = createModel(this.scope, modelId, modelParams, {
      ...(this.providerSessionId === undefined
        ? {}
        : { providerSessionId: this.providerSessionId }),
    });

    // 两格一起换：只换其中一格，下一次请求就会拿新模型配旧参数 —— 而请求体是在发请求那一刻
    // 从这两格拼出来的。模型实例本身带着 `id`，历史里上一个模型留下的推理凭证从一个字变成
    // 不能回传，判断就是靠它（`Message.modelId` 与 `model.id` 比）。
    this.model = model;
    this.params = params;
    this.client = client;

    // `definition` 这一格是 `readonly`（指向对象，不换指向），改对象里的字段是允许的。
    this.definition.modelId = modelId;
  }
}
