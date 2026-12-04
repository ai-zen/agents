/**
 * 配置补位 —— 缺字段 / 非法值在启动时补成出厂值。
 *
 * 补完之后「配置即事实」—— 文件里写着的就是运行时用的，使用方不必各自 `?? 出厂值`
 * 地再兜一层。
 *
 * 这里不是迁移：本仓没有发过旧版本（「不做…迁移或识别旧数据」），所以文件里
 * 没有一行「读旧形状」的代码。补位只往空位里放出厂值，用户写下的值一个都不改：
 *
 * - `ModelDefinition.tokenThresholds`：`handoff`（交接线，软）与 `guard`（阻断线，硬）两条整数阈值，
 *   缺哪条补哪条（见 `normalizeModelThresholds`）；
 * - `AppConfig.abortedMessageStrategy` / `abortedToolRoundStrategy`：缺失或非法 → 出厂默认
 *   （见 `normalizeAbortStrategies`）；
 * - `EndpointDefinition.capabilities`：整块缺失 → 同 id 出厂端点的能力位
 *   （见 `normalizeEndpointCapabilities`）；
 * - `ModelDefinition.primary`：一个端点最多一条，多出来的往后几条去掉
 *   （见 `normalizePrimaryModels`）。
 *
 * ## `defaultModel` 在这里不出现，是有意的
 *
 * 模型解析是三级（` 会话级覆盖 > Agent 定义 > 本字段 `，唯一实现在 `runtime/resolveModel.ts`），
 * `defaultModel` 就是全局兜底层。用户没配就没有兜底层，`createAgent` 会给出明确报错 ——
 * 那不是「缺省值缺位」，而是「用户没表态」。所以这里既不补也不清：清掉等于用户升级一次
 * 就静默丢一次自己配的兜底模型。
 *
 * 时机：`ConfigManager.read()` 读出即补位（内存里永远是当前形状）；落盘由
 * `ensureDefaultConfig()` 负责 —— 它比较补位结果与磁盘原文，不同才写回，因此补位只发生
 * 一次，且不会在每次启动时无谓地改写文件。
 */

import type { AppConfig, ModelDefinition, TokenThresholds } from "../types/index.js";
import { DEFAULT_APP_CONFIG } from "./constants.js";
import { REASONING_LEVELS, type ChatParams } from "@ai-zen/agents-core";

/** `ModelDefinition` 上两条阈值的字段名（当前唯一的形状） */
/**
 * `handoff` 缺失时的兜底。
 *
 * 只用在**迁移**那一次（老配置里模型行上的阈值 → agent 文件）：宁可给一个保守值，也不要让
 * agent 缺阈值 —— 缺阈值意味着既没有交接触发、也没有阻断保护。运行期不用它：`AgentDefinition`
 * 上的 `tokenThresholds` 是必填，缺了就是配置错。
 */
export const DEFAULT_HANDOFF_THRESHOLD = 128_000;

/**
 * 缺 `guard` 时按 `handoff` 的这个倍数补。
 *
 * 与出厂口径同一套比例：handoff = 窗口的 40%、guard = 窗口的 80%，所以硬线恒在软线的 2 倍处。
 */
export const GUARD_RATIO = 2;

/** 阈值只认正整数：0、负数、小数、非数字一律视为「这一格没填」 */
function toPositiveInt(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return undefined;
  return Math.floor(value);
}

/**
 * 老配置里的模型行 → 两条阈值线（**只在迁移那一次用**）。
 *
 * 阈值现在归 agent。上一个版本把它写在模型行上，所以迁移要读的是**未归一化**的那份配置：
 * 一旦 `normalizeConfig` 跑过，模型行上就没有这一格了。
 *
 * 缺失或不合法时的补法：`handoff` 缺 → `DEFAULT_HANDOFF_THRESHOLD`；`guard` 缺 → 软线的两倍。
 */
export function thresholdsFromModelRow(
  models: readonly unknown[],
  modelId: string | undefined,
): TokenThresholds {
  const row =
    modelId === undefined
      ? undefined
      : models.find((item) => (item as { id?: string }).id === modelId);
  const raw = (row as { tokenThresholds?: Record<string, unknown> } | undefined)?.tokenThresholds;

  const handoff = toPositiveInt(raw?.["handoff"]) ?? DEFAULT_HANDOFF_THRESHOLD;
  const guard = toPositiveInt(raw?.["guard"]) ?? handoff * GUARD_RATIO;

  return { handoff, guard: Math.max(guard, handoff + 1) };
}

export function normalizeConfig(config: AppConfig): { config: AppConfig; changed: boolean } {
  let changed = false;
  const models = (config.models ?? []).map((model) => {
    const adopted = adoptFactoryFamily(model);
    if (adopted !== undefined) changed = true;
    return adopted ?? model;
  });

  const next = {
    ...config,
    models,
    // 端点数组浅拷贝：能力位补齐会改元素，不把副作用浇到调用方手里的旧对象上
    endpoints: (config.endpoints ?? []).map((endpoint) => ({ ...endpoint })),
  } as AppConfig;

  const primaries = normalizePrimaryModels(next.models);
  if (primaries.changed) {
    next.models = primaries.models;
    changed = true;
  }
  if (normalizeAbortStrategies(next)) changed = true;
  if (normalizeEndpointCapabilities(next)) changed = true;

  if (!changed) return { config, changed };
  return { config: next, changed };
}

/**
 * 旧配置里的参数补丁 → 封闭语义（`ChatParams`）。
 *
 * 上一版把「思考」写成厂商键（`thinking` / `reasoning_effort`），这一版只收一个档位。迁移是
 * 一次性、显式的一次换算：
 *
 * - `reasoning_effort: "none"` → `reasoningLevel: "off"`，其余取值原样搬（服务方那边的映射归它）；
 * - 只有开关没有档位（`thinking: { type: "enabled" }`）：按那一家的默认档补上 `high`。
 *   DeepSeek 官方文档写明「思考模式默认开启、默认档位 high」，所以这等于原请求；
 * - `thinking: { type: "disabled" }` → `off`；
 * - `provider_options`（网关用来要摘要的那一格）不再需要：Responses 面用 `include` 要凭证；
 * - 其余键（`max_tokens` / `temperature` / `stop`）按新名字搬。
 *
 * 厂商键在迁移之后不保留 —— 新形状里没有它们的位置：要么被一个档位取代，要么被方言取代。
 * 留在配置里的只有封闭语义那四格。
 */
function normalizeModelParams(params: Record<string, unknown>): ChatParams {
  const next: ChatParams = {};
  const thinking = params["thinking"] as { type?: string } | undefined;
  const effort = params["reasoning_effort"];

  if (typeof effort === "string") {
    const level = effort === "none" ? "off" : effort;
    if ((REASONING_LEVELS as readonly string[]).includes(level)) {
      next.reasoningLevel = level as ChatParams["reasoningLevel"];
    }
  } else if (thinking?.type === "enabled") {
    next.reasoningLevel = "high";
  } else if (thinking?.type === "disabled") {
    next.reasoningLevel = "off";
  }

  if (typeof params["temperature"] === "number") next.temperature = params["temperature"] as number;
  if (typeof params["max_tokens"] === "number")
    next.maxOutputTokens = params["max_tokens"] as number;
  if (Array.isArray(params["stop"])) next.stop = params["stop"] as string[];

  return next;
}

/**
 * 旧配置里的模型补上出厂声明里那一格（族名与档位）。
 *
 * 只认出厂清单里同 id 的那一条：那是**同一份事实**的另一次抄写，不是替用户猜一个。清单里没有的
 * （用户自建模型）一个字都不补 —— 它该在写入时把族名带上，缺了就按 `config_invalid` 报出来，
 * 而不是由这一层挑一个能跑的。
 *
 * 为什么需要它：`family` 是这一版才有的必填格，上一版写下的 `config.json` 里没有它。升级之后
 * 不让出厂那 27 条模型全部报「未知的模型族」，是这一处的全部目的。
 */
function adoptFactoryFamily(model: ModelDefinition): ModelDefinition | undefined {
  if (model.family !== undefined) return undefined;

  const factory = DEFAULT_APP_CONFIG.models.find((item) => item.id === model.id);
  if (factory?.family === undefined) return undefined;

  return {
    ...model,
    family: factory.family,
    ...(model.reasoningLevels === undefined && factory.reasoningLevels !== undefined
      ? { reasoningLevels: factory.reasoningLevels }
      : {}),
    ...(model.defaultParams === undefined
      ? {}
      : { defaultParams: normalizeModelParams(model.defaultParams as Record<string, unknown>) }),
  };
}

/** 合法的中断策略取值（与 core 的枚举一致） */
export const ABORTED_MESSAGE_STRATEGIES = ["keep", "drop"] as const;
export const ABORTED_TOOL_ROUND_STRATEGIES = ["fill", "drop"] as const;

/** 缺失 / 非法 → 出厂默认；返回是否有改动（直接改写传入对象） */
export function normalizeAbortStrategies(config: AppConfig): boolean {
  let changed = false;
  if (
    !ABORTED_MESSAGE_STRATEGIES.includes(
      config.abortedMessageStrategy as (typeof ABORTED_MESSAGE_STRATEGIES)[number],
    )
  ) {
    config.abortedMessageStrategy = DEFAULT_APP_CONFIG.abortedMessageStrategy;
    changed = true;
  }
  if (
    !ABORTED_TOOL_ROUND_STRATEGIES.includes(
      config.abortedToolRoundStrategy as (typeof ABORTED_TOOL_ROUND_STRATEGIES)[number],
    )
  ) {
    config.abortedToolRoundStrategy = DEFAULT_APP_CONFIG.abortedToolRoundStrategy;
    changed = true;
  }
  return changed;
}

/**
 * 补齐端点缺失的能力位声明（`EndpointDefinition.capabilities`）。
 *
 * ## 为什么要补
 *
 * `capabilities.filesApi` 是能力位里的一项 —— 它把 `view_image` 的判定从「端点 id
 * 是不是 `deepseek`」改成「看这一位」，而出厂只有 deepseek 打了 `true`。
 * 端点本身只补缺不覆盖（`ConfigManager.withFactoryEndpoints`：缺的同 id 端点整条补上，已在配置里的
 * 一个字段都不改），于是「端点还在、但缺这一块」的情形没有别的路径会补 —— 只要这一格是空的，
 * 这个 deepseek 端点的 `supportsFilesApi()` 就恒为 `false`：
 *
 *   · 出厂承诺的「deepseek 走 Files API」对这些配置从未生效；
 *   · 而且全程静默 —— 「未声明能力位」和「缺 apiKey」两个分支都不发 warning，
 *     图片 / `view_image` / MCP 媒体就悄悄退化成 base64 内联，请求体随历史膨胀。
 *
 * 这是「默认值缺位」，不是「用户选择」，所以由这里补 —— 与模型清单不同，端点本身仍然
 * 归用户所有，本层只往空位里放出厂默认。
 *
 * ## 边界：只补整体缺失，绝不覆盖
 *
 * - `capabilities` 整体缺失 → 按同 id 的出厂端点补上整块；
 * - `capabilities` 已存在（哪怕是 `{}`、哪怕写着 `filesApi: false`）→ 一个字段都不动：
 *   用户已经表过态，`false` 就是「我不走 Files API」；
 * - 端点 id 不在出厂清单（用户自建）→ 不动：本层不知道它是否真有 `/files`，
 *   猜错会把上传请求打到不存在的接口上。
 *
 * @returns 是否有改动（直接改写传入对象）
 */
export function normalizeEndpointCapabilities(config: AppConfig): boolean {
  let changed = false;
  for (const endpoint of config.endpoints ?? []) {
    if (endpoint.capabilities != null) continue;
    const factory = (DEFAULT_APP_CONFIG.endpoints ?? []).find((item) => item.id === endpoint.id);
    if (!factory?.capabilities) continue;
    endpoint.capabilities = { ...factory.capabilities };
    changed = true;
  }
  return changed;
}

/**
 * 收敛「一个端点最多一条首要模型」（`ModelDefinition.primary`）。
 *
 * ## 为什么需要收敛
 *
 * 这一位是客户端用来说「首启只选服务商时，该把这个端点的哪个模型设成默认」的。两条 `primary`
 * 同时成立时这件事没有答案 —— 而它不该以「看谁运气好地排在前面」这种形式在客户端各自
 * 决定一遍：两处实现会把同一个配置读出两个结果。所以规则定在这里，一处实现：
 *
 * - 按清单顺序，每个端点第一条 `primary: true` 生效；
 * - 同一端点上后面那些 `primary` 被去掉（只去这一位，模型本身一字不动）；
 * - 一条都没有端点 → 不补。补哪一条都是替用户挑模型，而「没有首要模型」是合法状态
 *   （用户自建端点常常如此），客户端那时应当退化为「让用户自己选」（CLI 是 `/model`）。
 *
 * 入参对象不被就地修改：要改的那条换成浅拷贝，其余原样返回（与同文件其它 normalize 一致）。
 */
export function normalizePrimaryModels(models: readonly ModelDefinition[]): {
  models: ModelDefinition[];
  changed: boolean;
} {
  const seen = new Set<string>();
  let changed = false;
  const next = models.map((model) => {
    if (model.primary !== true) return model;
    if (!seen.has(model.endpointId)) {
      seen.add(model.endpointId);
      return model;
    }
    changed = true;
    const copy = { ...model };
    delete copy.primary;
    return copy;
  });
  return { models: next, changed };
}
