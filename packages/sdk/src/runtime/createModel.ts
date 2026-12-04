/**
 * 模型装配 —— 配置里的「模型这一行」变成 core 认的那一个 `Model` 实例。
 *
 * 三样东西合成一个实例：端点（地址、鉴权、附加头 → 一个 OpenAI 兼容客户端）、族（`family`，
 * 决定用哪个方言类）、模型这一行的事实（窗口、输出上限、模态、档位 → `declaration`）。
 *
 * 配置在这里只做**选择**：选端点、选族、选模型名。形状不写进配置 —— 形状在方言类里。于是
 * 「这个端点该怎么说话」这件事只有一处答案，而那一处是代码、可测、可逐字节比对。
 */

import OpenAI from "openai";

import type { ChatParams, Model, ModelDeclaration, ReasoningLevel } from "@ai-zen/agents-core";

import { CLIENT_USER_AGENT } from "../shared/clientInfo.js";
import { declarationOf } from "../models/declaration.js";
import { buildModel } from "../models/registry.js";
import type { ModelDefinition, AppConfig, EndpointDefinition } from "../types/index.js";

/**
 * 装配结果：模型实例 + 这一次请求的参数。
 *
 * 参数与实例分开：同一个模型可以被不同 Agent 用不同档位调用，而实例（客户端、声明、族）不变。
 */
export interface AgentModel {
  model: Model;
  params: ChatParams;
  /**
   * 同一个端点、同一份鉴权的裸客户端。
   *
   * 只给「不经过 Agent 的一次性小请求」用（会话起名、交接摘要）：它们不流式、不带工具，
   * 也不需要 `Model` 那套事件。Agent 自己的请求一律走 `model`。
   */
  client: OpenAI;
}

/**
 * 参数覆盖 —— 浅合并，一行。
 *
 * 合并的两份都是封闭语义（`ChatParams`），不解释键名：档位的翻译在方言里。
 */
function mergeParams(base: ChatParams | undefined, overrides: ChatParams | undefined): ChatParams {
  if (!overrides || Object.keys(overrides).length === 0) return base ?? {};
  return { ...base, ...overrides };
}

/** 从 Scope 的配置装配（Agent 走这条） */
export function createModel(
  scope: { config: AppConfig },
  modelId: string,
  overrides?: ChatParams,
  options?: { providerSessionId?: string },
): AgentModel {
  return createModelFromConfig(scope.config, modelId, overrides, options);
}

/**
 * 从配置本身装配（不需要 Scope）。
 *
 * 只在「不经过 Agent 的一次性小请求」里用；Agent 走 {@link createModel}（它多一层
 * `scope.config` 的取法，两者最终落到这里）。
 */
export function createModelFromConfig(
  config: AppConfig,
  modelId: string,
  overrides?: ChatParams,
  options?: { providerSessionId?: string },
): AgentModel {
  const definition = config.models.find((model) => model.id === modelId);
  if (!definition) throw new Error(`Model "${modelId}" not found`);

  const endpoint = endpointOf(config, definition);
  const headers = headersOf(endpoint, options?.providerSessionId);
  const client = clientFor(endpoint, headers);

  const model = buildModel(definition.family, {
    id: definition.id,
    wireName: definition.modelName || definition.id,
    declaration: declarationOf(definition, endpoint),
    client,
    headers,
  });

  return { model, params: mergeParams(definition.defaultParams, overrides), client };
}

/**
 * 只要一个客户端的那条路（辅助小请求：会话起名、交接摘要）。
 *
 * 它们不流式、不带工具、不需要 `Model` 的那套东西，拿一个配好的客户端就够。
 */
export function createClientFromConfig(
  config: AppConfig,
  modelId: string,
  options?: { providerSessionId?: string },
): { client: OpenAI; wireName: string; params: ChatParams } {
  const definition = config.models.find((model) => model.id === modelId);
  if (!definition) throw new Error(`Model "${modelId}" not found`);

  const endpoint = endpointOf(config, definition);

  return {
    client: clientFor(endpoint, headersOf(endpoint, options?.providerSessionId)),
    wireName: definition.modelName || definition.id,
    params: definition.defaultParams ?? {},
  };
}

/** 一条模型定义 → 它的端点（缺端点或不带 key 都当场报错，不兜底） */
function endpointOf(config: AppConfig, definition: ModelDefinition): EndpointDefinition {
  const endpoint = config.endpoints.find((item) => item.id === definition.endpointId);

  if (!endpoint) {
    throw new Error(
      `Endpoint "${definition.endpointId}" of model "${definition.id}" is not configured`,
    );
  }

  if (!endpoint.apiKey) {
    throw new Error(`API key for endpoint "${endpoint.name}" is not set`);
  }

  return endpoint;
}

/**
 * 端点要带的头：自称 + 会话标识 + 用户自己写的。
 *
 * 一处造、两处用：客户端拿它发请求，`messages` 那一族（不走 SDK）也拿它 —— 少一个
 * `x-opencode-session`，网关直接回 MissingSessionID。
 */
function headersOf(
  endpoint: EndpointDefinition,
  providerSessionId: string | undefined,
): Record<string, string> {
  return {
    // 自称：有些服务方要求客户端用自己的名字，而不是通用 SDK 的名字
    "User-Agent": CLIENT_USER_AGENT,
    // 端点声明了「上下文标识放哪个头」就填上；`headers` 里同名的（用户显式写的）盖在后面
    ...providerSessionHeaderOf(endpoint, providerSessionId),
    ...endpoint.headers,
  };
}

/** 端点 → 一个 OpenAI 兼容客户端（三个族都从这同一个客户端出发） */
function clientFor(endpoint: EndpointDefinition, headers: Record<string, string>): OpenAI {
  return new OpenAI({
    apiKey: endpoint.apiKey,
    baseURL: endpoint.baseUrl,
    defaultHeaders: headers,
  });
}

/**
 * 端点声明了「上下文标识放哪个头」、并且这次有一个 ref 时，交出那一格。
 *
 * 为什么要端点说一声才带：服务方认的头名各不相同，写死一个只对一家有效、对其余的是噪音。
 * 没声明就返回空对象，请求一个字节都不变。
 */
function providerSessionHeaderOf(
  endpoint: EndpointDefinition | null | undefined,
  providerSessionId: string | undefined,
): Record<string, string> {
  if (endpoint?.providerSessionHeader === undefined || providerSessionId === undefined) return {};
  return { [endpoint.providerSessionHeader]: providerSessionId };
}
