/**
 * ACP 的 `configOptions`：一段会话此刻能换的那两格（模型、思考档），以及它们变了怎么告诉客户端。
 *
 * 为什么要有这一份：ACP 客户端此前**换不了模型、也换不了思考档** —— 宿主那边 `session.setModel` 早就
 * 在，而这一层一个字节都没往外说。协议把这件事表达成按会话的一张表（`configOptions`）：
 * - `session/new` 与 `session/resume` 的答复里各带一份（`initialize` 那一格**不广告**：那是能力位，
 *   广告了就得把整套 per-session 的方法实现出来，而我们是按会话给的）；
 * - `session/set_config_option` 收一格，答复带回**整张表**（协议：答复里的那一份把客户端的整份换掉）；
 * - 别处（CLI / 桌面端）换了之后推一片 `config_option_update`（也是整份替换）。
 *
 * 这一份只做折算与那笔账：候选与当前值怎么摆（纯函数）、`set_config_option` 的入参认不认、
 * 以及「这一段上一次发出去的是哪一张表」。**判据不在这一层**：模型在不在配置里、档位在不在那一台
 * 模型上，都由宿主的 `session.setModel` 答（它已经会拒）；这一层只认 `configId` 认不认得、`value`
 * 是不是 `{ type: "id" }` 那一支。
 *
 * 这里会出什么错：把一格 `currentValue` 摆成候选里没有的值，客户端会按协议把它当成一份坏表
 * （`currentValue` MUST be one of the `value`s in `options`）—— 所以每一个下拉都先把当前值放进候选
 * 再说话，见 {@link configOptionsOf}。
 */
import { REASONING_LEVELS } from "@ai-zen/agents-core";

import type { SessionConfigOption } from "@agentclientprotocol/sdk/experimental/v2";

import { invalidParams } from "./failures.js";

/**
 * 两个下拉的 `configId`。稳定不动：客户端记着它们（`session/set_config_option` 的入参只有这两个值
 * 是我们认的），换一次名字就等于让所有客户端对着一个已改名的 id 说 -32602。
 */
export const MODEL_CONFIG_ID = "model";
export const THINKING_CONFIG_ID = "thinking";

/**
 * 思考档那一格的「跟随定义」：行上 `thinkingLevel` 是 `null` 时就是它。
 *
 * 取 `"default"` 而不是某一个档位名（`off` / `low` / …）：它与内核那张封闭表
 * （{@link REASONING_LEVELS}）里的任何一个都不重名，选中它也就不会与「把档位设成 low」混成同一件事。
 */
export const DEFAULT_THINKING_VALUE = "default";

/** 会话行上那两格（`session.create` / `session.list` / `session.setModel` 交回的行里都有） */
export interface SessionConfigFacts {
  /** 这一段点名的模型；`null` 是行上没有点名（今天 `Sessions.create` 落的就是解析出来的那一台） */
  readonly modelId: string | null;
  /** 这一段点名的思考档；`null` 是跟随定义 */
  readonly thinkingLevel: string | null;
}

/** `models.text.list` 那一行的形状：这一层只读 `id` / `name` / `reasoningLevels` / `contextWindow` 四格，其余原样不看 */
export interface ConfigModelRow {
  readonly id?: unknown;
  readonly name?: unknown;
  readonly reasoningLevels?: unknown;
  /** 这台模型的上下文窗口；模型那一行没写就没有这一格（`usage_update` 的 `size` 读它） */
  readonly contextWindow?: unknown;
}

/**
 * 一行上那两格读成 {@link SessionConfigFacts}；读不出来的（不是对象）交回 `undefined`。
 *
 * 一格都不在时按缺省那两格算（`null`）：那是行上「没有点名什么」的意思，而一行的形状由宿主的 schema
 * 先卡过，这一层不另判一遍。
 */
export function configFactsOf(row: unknown): SessionConfigFacts {
  const record = typeof row === "object" && row !== null ? (row as Record<string, unknown>) : {};
  const modelId = record["modelId"];
  const thinkingLevel = record["thinkingLevel"];
  return {
    modelId: typeof modelId === "string" && modelId !== "" ? modelId : null,
    thinkingLevel: typeof thinkingLevel === "string" && thinkingLevel !== "" ? thinkingLevel : null,
  };
}

/**
 * 一片 `_session` 更新里那一行读出来的那两格；不是那一片、行已经没了（`session: null`）、
 * 或者那一格读不出来时交回 `undefined` —— 那几种情形要说的话都不在这张表上。
 */
export function sessionConfigFactsOf(update: unknown): SessionConfigFacts | undefined {
  if (typeof update !== "object" || update === null) return undefined;
  const record = update as Record<string, unknown>;
  if (record["sessionUpdate"] !== "_session") return undefined;
  const row = record["session"];
  if (typeof row !== "object" || row === null) return undefined;
  return configFactsOf(row);
}

/**
 * 这一段的两张下拉（模型、思考档）。
 *
 * 两处都要摆对：
 * - **`currentValue` 一定在 `options` 里**（协议的硬要求）：行上那一格不在候选里时（模型被从配置里
 *   删了、档位不再由那一台模型声明），先把它自己摆成一条候选，再说话；
 * - **换模型之后思考档的候选跟着变**：档位是那一台模型声明的（`reasoningLevels`），所以这张表每次都
 *   按「行上此刻那一台模型」重算整份，而不是记住上一次那几档。
 *
 * 模型那一格在行上没有点名（`modelId === null`）时**整个不出现**：那一段此刻有效的是哪一台模型由宿主
 * 三级解析定（定义那一级、再到设置的 `defaultModel`），这一层不去解析第二遍（两处解析迟早分家），
 * 说不出来就不摆一个说不出来的下拉。今天这个空值走不到：`Sessions.create` 落的是解析出来的那一台。
 */
export function configOptionsOf(
  facts: SessionConfigFacts,
  models: readonly ConfigModelRow[],
): SessionConfigOption[] {
  const options: SessionConfigOption[] = [];
  const model = modelOptionOf(facts, models);
  if (model !== undefined) options.push(model);
  options.push(thinkingOptionOf(facts, models));
  return options;
}

/**
 * 模型那一格：候选是 `models.text.list` 那几台，当前值是行上点名的那一台。
 *
 * 行上点名的那一台不在清单里（配置里删了、或者是一条认不出的旧行）时把它自己摆在最前面：不摆的话
 * `currentValue` 就落在候选之外，那是对端眼里的坏表；摆在最前面是因为它就是此刻生效的那一台。
 */
function modelOptionOf(
  facts: SessionConfigFacts,
  models: readonly ConfigModelRow[],
): SessionConfigOption | undefined {
  const current = facts.modelId;
  if (current === null) return undefined;
  const listed: { value: string; name: string }[] = [];
  for (const row of models) {
    if (typeof row.id !== "string" || row.id === "") continue;
    // 一行的显示名：`name` 非空就用它，否则退回 id（下拉里不出现一个没有名字的选项）
    listed.push({
      value: row.id,
      name: typeof row.name === "string" && row.name !== "" ? row.name : String(row.id),
    });
  }
  const options = listed.some((one) => one.value === current)
    ? listed
    : [{ value: current, name: current }, ...listed];
  return {
    type: "select",
    configId: MODEL_CONFIG_ID,
    name: "Model",
    category: "model",
    currentValue: current,
    options,
  };
}

/**
 * 思考那一格：候选是「跟随定义」加这台模型能选的那几档，当前值是行上那一格。
 *
 * 一台模型一档都不声明（`reasoningLevels` 空）时这一格**照旧在，只剩「跟随定义」**：不藏它，客户端
 * 手里的 `configId` 集合才不随换模型而忽多忽少 —— 换到一台没有档位的模型上时那一格从「几档」变成
 * 「一档」，用户看见的是「这一台没得选」，而不是一个凭空少了一格再空出来的下拉。至于把某人的档位
 * 设成这一台上的某一档，那是宿主 `session.setModel` 的判据（它回一句「这台模型没有声明这一档」）。
 *
 * 档位算的是**配置声明的那些 ∩ 内核那张封闭表**（`REASONING_LEVELS`）：配置里写着内核认不出的名字
 * （`turbo`）时那一档永远发不出去，摆成候选就是给界面一个选中之后什么都做不了的档。这与宿主写行时
 * 那一道判（`selectableLevelsOf`）是同一个交集 —— 宿主没有把这一格摆到线上，所以这一层要自己算一次。
 */
function thinkingOptionOf(
  facts: SessionConfigFacts,
  models: readonly ConfigModelRow[],
): SessionConfigOption {
  const levels = levelsOf(facts.modelId, models);
  const options: { value: string; name: string; description?: string }[] = [
    {
      value: DEFAULT_THINKING_VALUE,
      name: "Model default",
      description: "Use the reasoning level the model's own defaults set",
    },
  ];
  const current = facts.thinkingLevel ?? DEFAULT_THINKING_VALUE;
  // 行上那一档不在这台模型的候选里（换了模型、或者配置改了宣言）：它自己占一条，否则 currentValue
  // 落在候选之外
  if (current !== DEFAULT_THINKING_VALUE && !levels.includes(current)) {
    options.push({ value: current, name: current });
  }
  for (const level of levels) options.push({ value: level, name: level });
  return {
    type: "select",
    configId: THINKING_CONFIG_ID,
    name: "Thinking",
    category: "thought_level",
    currentValue: current,
    options,
  };
}

/** 那一台模型此刻能选的档位：配置声明过的那些，按内核那张表的顺序（与宿主那一份交集同一个口径） */
function levelsOf(modelId: string | null, models: readonly ConfigModelRow[]): readonly string[] {
  if (modelId === null) return [];
  const row = models.find((one) => one.id === modelId);
  const declared = Array.isArray(row?.reasoningLevels) ? row.reasoningLevels : [];
  return REASONING_LEVELS.filter((known) => declared.includes(known));
}

export type ConfigChoice = { readonly modelId: string } | { readonly thinkingLevel: string | null };

/**
 * `session/set_config_option` 的入参折成宿主 `session.setModel` 的那一格。
 *
 * 入参是**扁的**：`{ sessionId, configId, type, value }` —— 协议那一支 `anyOf` 把 `type` 与 `value`
 * 摆在同一个对象上（不是包在 `value` 里），别照直觉去读 `params.value.value`。
 *
 * 这一层只认两件事，别的都交给宿主：`configId` 认得不得（不认得按协议拒 `-32602`，且一个字节都不动
 * 配置），以及 `value` 是不是 `{ type: "id", value }` 那一支（我们这两个下拉都是 id 那一种；
 * `boolean` 与不认得的类型我们不支持，按协议也是 `-32602`）。
 *
 * 值**合不合法**（那台模型有没有这一档、配置里有没有这台模型）不在这里判：宿主 `session.setModel`
 * 已经会拒（`thinking-level-invalid` / `model-missing`，都是 `invalid-params`），同一件事写两遍迟早
 * 两样。这里只能说清「认不出的是哪一个」。
 */
export function configChoiceOf(request: {
  readonly configId?: unknown;
  readonly type?: unknown;
  readonly value?: unknown;
}): ConfigChoice {
  const configId = request.configId;
  if (configId !== MODEL_CONFIG_ID && configId !== THINKING_CONFIG_ID) {
    throw invalidParams(
      `Unknown config option ${JSON.stringify(configId)}: this agent has "${MODEL_CONFIG_ID}" and "${THINKING_CONFIG_ID}"`,
    );
  }
  if (request.type !== "id") {
    throw invalidParams(
      `Cannot set config option "${configId}": this agent takes {"type":"id"} values only, not ${JSON.stringify(request.type)}`,
    );
  }
  const id = request.value;
  if (typeof id !== "string" || id === "") {
    throw invalidParams(
      `Cannot set config option "${configId}": the value has to be a non-empty value id`,
    );
  }
  if (configId === MODEL_CONFIG_ID) return { modelId: id };
  return { thinkingLevel: id === DEFAULT_THINKING_VALUE ? null : id };
}

/**
 * 这一段上一次发出去的那张配置表，按会话。
 *
 * 为什么要记：`_session` 是「整行变了就发」—— 排队条数一动就一片，每片都重算一遍那张表只是白跑一趟
 * 宿主查询；而真发出去的那一份要是与上一次逐格相同，再发一片 `config_option_update` 就只是噪声
 * （对端那边一个下拉都没变，却要按协议整份换掉一次）。
 *
 * 答复里带出去的那两处（`session/new` / `session/resume` / `session/set_config_option`）也走这一格：
 * 带出去就算发过，随后的 `_session` 快照不会把同一张表再补一片。
 *
 * 一段会话收场就忘（`forget`）：那一段的流没了，这条连接上不会再收到它的片，留着的账没有用处。
 */
export class ConfigOptionStates {
  private readonly sent = new Map<
    string,
    { readonly facts: SessionConfigFacts; readonly table: string }
  >();

  /**
   * 行上那两格与上一次记着的是同一对：这一片不必重算那张表（`_session` 整行变了就发，
   * 排队条数一动也一片，而那两格一个字没动）。
   */
  unchanged(sessionId: string, facts: SessionConfigFacts): boolean {
    const last = this.sent.get(sessionId);
    return last !== undefined && factsKeyOf(last.facts) === factsKeyOf(facts);
  }

  /** 这一张表要不要发出去：与上一次记着的那一份逐格相同就不发，交回 `false`；同时记下这一份 */
  advance(
    sessionId: string,
    facts: SessionConfigFacts,
    options: readonly SessionConfigOption[],
  ): boolean {
    const table = JSON.stringify(options);
    const last = this.sent.get(sessionId);
    this.sent.set(sessionId, { facts, table });
    return last === undefined || last.table !== table;
  }

  /**
   * 这一段上一次记着的那两格（模型与思考档）；没记过就是 `undefined`。
   *
   * 用它的是 `usage_update` 的 `size`：报上下文窗口要知道这一段此刻是哪一台模型，而“此刻是哪一台”
   * 只有这一笔账记着（`_session` 整行一变就记）。
   */
  factsOf(sessionId: string): SessionConfigFacts | undefined {
    return this.sent.get(sessionId)?.facts;
  }

  /** 这一段收场了（流没了、退了订、会话被删）：它那一笔账一起清掉 */
  forget(sessionId: string): void {
    this.sent.delete(sessionId);
  }

  clear(): void {
    this.sent.clear();
  }
}

/** 那两格折成一把比较用的钥匙：只有跟着它变的那些格才进得去 */
function factsKeyOf(facts: SessionConfigFacts): string {
  return `${facts.modelId ?? ""}\u0000${facts.thinkingLevel ?? ""}`;
}
