/**
 * 这段会话用哪个模型、带什么参数：会话级覆盖 > Agent 定义 > 全局默认。三级解析只有这一处实现。
 *
 * 每一级都核同一件事：那个 id 在配置里真的有一条模型，而且它指向的端点有地址。核不过就停在那一级
 * 并抛错，不往下掉 —— 会话行上那个 id 是选过的，掉了它会静默地换成另一台模型，界面上看不出异常。
 * 建会话与唤醒都走这一处：解析不出就不落行、不造执行体，失败停在发起的那一刻。
 *
 * 参数也在这里落定（`paramsOf`）：模型选谁、这一次请求带什么档位，是同一件事的一次回答。
 * 分开两处的话，行上改了一格而请求里没改，界面上画的东西与真正跑的不是一回事。
 * 那一份参数是「模型那一行的默认值（`defaultParams`）」叠上「会话行上的思考档」，后者压过前者；
 * 端点上那两格（用户手写的 `headers`、会话标识进哪个头）也从这里交给模型，拼头的次序只有一处
 * （`ChatCompletionsModel.wireHeaders`）。
 * 思考档位这一格有**两张表**（配置为这台模型声明的、内核那张封闭表），交集也只有这一处
 * （`selectableLevelsOf`）：写行时按它严格拒，唤醒时按内核那张表容错并留一行日志。
 */
import { REASONING_LEVELS } from "@ai-zen/agents-core";
import type { ChatParams, Model, ModelDeclaration, ReasoningLevel } from "@ai-zen/agents-core";

import type { App } from "../app/App.js";
import type { Log } from "../app/ports.js";
import { type ConfigModel } from "../config/Config.js";
import { newProviderSessionId } from "./clientInfo.js";
import { HostError } from "../link/hostError.js";
import { MODEL_FAMILIES, familyNames, familyOf } from "./registry.js";
import type { SettingsView } from "../settings/Settings.js";

export type ModelDeps = Pick<App, "config" | "settings" | "definitions" | "assets" | "log" | "fetch">;

export interface ModelRequest {
  /** 会话行上的覆盖；null 与不传是同一件事 */
  readonly sessionModelId?: string | null;
  /**
   * 会话行上的思考档位；null 与不传是同一件事：跟随定义。
   * `AgentDefinition` 今天没有档位这一格，所以那两个值落到 `params` 上都是「不指定」。
   */
  readonly sessionThinkingLevel?: string | null;
  /** 这次要用的定义；null 与不传是同一件事：没有指名任何定义 */
  readonly agentId?: string | null;
  /**
   * 这一段会话在服务方那一侧的标识：端点声明了 `providerSessionHeader` 时，它进那个头。
   *
   * 会话域给的是会话 id（一段会话一串、跨重启不变，服务方那一侧的前缀缓存才命中同一份）；起名那一趟
   * 给的是它为之起名的那一段的 id（旧版 `host/src/modules/session/auto-name.ts:196`）。没有会话的两
   * 条路（`runtime.agent.runOnce`、自己绑了模型的子代理）不给，{@link at} 现造一串 —— 旧版同一处：
   * `reference/agents/packages/sdk/src/runtime/createAgent.ts:152` 的
   * `options.providerSessionId ?? newProviderSessionId()`。
   */
  readonly providerSessionId?: string;
  /**
   * 这一次解析所处的处境：第三级（`defaultModel`）按它读 —— 有项目语境的给那一段会话所属项目那一层
   * 的合成结果（`settings.scoped(...)`），没有的（自验脚本、没有会话的两条路）不给，读的是数据根那
   * 一份（`TRD.md` §18：项目那一份能覆盖全部格，项目赢）。
   */
  readonly settings?: SettingsView;
}

export interface ResolvedModel {
  /** 配置里那一条的 id，落进会话行的那一格 */
  readonly modelId: string;
  readonly model: Model;
  /**
   * 这一次请求该带的参数，交给执行体（`agent.params`）：模型那一行的默认参数（`defaultParams`）
   * 叠上会话行上的思考档位（后者压过前者，见 `paramsOf`）。
   */
  readonly params: ChatParams;
}

export function resolveModel(app: ModelDeps, request: ModelRequest): ResolvedModel {
  const sessionModelId = request.sessionModelId ?? null;
  // 三个出口都要带上这一段会话的档位：参数跟着会话走，不跟着哪一级解析出来的模型走
  const thinkingLevel = request.sessionThinkingLevel ?? null;
  if (sessionModelId !== null) {
    return at(
      app,
      `会话行上点名的那台模型「${sessionModelId}」`,
      sessionModelId,
      thinkingLevel,
      request.providerSessionId,
    );
  }

  const agentId = request.agentId ?? null;
  const definition = agentId === null ? undefined : app.definitions.get(agentId);
  if (agentId !== null && definition === undefined) {
    throw new HostError(
      "invalid-params",
      "agent-missing",
      `这一段解析不出模型：数据根上没有 id 为「${agentId}」的助手定义`,
      { entity: "agent", agentId },
    );
  }
  if (definition !== undefined && definition.modelId !== null) {
    return at(
      app,
      `助手「${agentId}」绑定的那台模型`,
      definition.modelId,
      thinkingLevel,
      request.providerSessionId,
    );
  }

  const fallback = (request.settings ?? app.settings).defaultModel;
  if (fallback !== null) {
    return at(app, `配置里的 defaultModel`, fallback, thinkingLevel, request.providerSessionId);
  }

  // 句子把三级各自缺什么一次说清：只说「没有模型」时，人得自己猜该去配置里补一格还是去定义里补一格
  const missed = [
    "会话行上没有模型 id",
    agentId === null ? "也没有指名任何助手" : `助手「${agentId}」上也没有 modelId`,
  ];
  throw new HostError(
    "invalid-params",
    "model-missing",
    `这一段解析不出模型：${missed.join("，")}，而配置里也没有 defaultModel`,
    { entity: "model" },
  );
}

/**
 * 直接按一个 id 落定（不走那三级）。
 *
 * 只有子代理那一处用它：子代理绑的是一台**指定的**模型，它既不是会话行上的覆盖、也不是定义表里的
 * 那一条（项目层的子代理根本不在定义表里）。`source` 是给失败句子用的那一句读法，调用方写清是哪
 * 一条子代理要的 —— 否则用户看到「the session model override」会去改会话行，而那与这一台无关。
 *
 * `providerSessionId` 与 {@link resolveModel} 那一格同一件事：给了就用它（起名那一趟给的是它为之
 * 起名的那一段会话的 id，旧版 `auto-name.ts:196` 同一串），不给就现造一串（子代理拿着的是自己那份
 * 上下文，不该报父会话那一串，旧版 `subAgentTools.ts:51-57`）。
 */
export function modelById(
  app: ModelDeps,
  modelId: string,
  source: string,
  thinkingLevel: string | null = null,
  providerSessionId?: string,
): ResolvedModel {
  return at(app, source, modelId, thinkingLevel, providerSessionId);
}

/**
 * 一级落定：把 id 换成一台造好的模型，连同这一段会话该带的参数。
 * `source` 是这一级的读法，句子带上它才知道该去改哪里。
 * 这里会出什么错：配置里那一条在这、而端点没地址时照样把模型造出来，失败会推迟到第一次请求，
 * 句子从「这条模型用不了」变成「连接被拒」。
 */
function at(
  app: ModelDeps,
  source: string,
  modelId: string,
  thinkingLevel: string | null,
  providerSessionId: string | undefined,
): ResolvedModel {
  const found = app.config.model(modelId);
  if (found === undefined) {
    throw new HostError(
      "invalid-params",
      "model-missing",
      `用不了${source}：配置里没有 id 为「${modelId}」的模型，或者它所在的端点没有 baseUrl`,
      { entity: "model", modelId },
    );
  }
  // 参数是「这一行写在配置里的默认值」与「行上那两格」合出来的那一份
  //（表外的键在 `defaultsOf`、表外的档位在 `paramsOf` 各自跳过并记一行，唤醒不因为一格写坏就停在这里）
  const params = paramsOf(thinkingLevel, found.model, app.log);
  // 出网标识：调用方给了就用它（会话域给的是会话 id，重启后不变，服务方那一侧才认得出是同一段
  // 上下文）；没给就现造一串 —— 一次性会话与自己绑了模型的子代理都是这一支
  //（旧版 `createAgent.ts:152` 的 `options.providerSessionId ?? newProviderSessionId()`）
  const providerSession = providerSessionId ?? newProviderSessionId();
  // 族名 → 构造器只有一张表（`models/registry.ts`，旧版 `models/registry.ts` 同一处）：这一条模型用
  // 哪个类造，只在这里定一次。没写 `family` 的走本仓默认那一族，报告体与改动前逐字节相同
  const family = familyOf(found.model.family);
  const Constructor = MODEL_FAMILIES[family];
  // 写了一个这一版没有实现的名字：停在这里，不降级到 chat 面 —— 那会让请求体变成用户没选的形状，
  // 端点回的是「参数错」，而配置里看起来只是写了个族名（旧版同一处报 `config_invalid`）
  if (Constructor === undefined) {
    throw new HostError(
      "invalid-params",
      "model-family-unsupported",
      `用不了${source}：模型「${found.model.id}」写着 family「${family}」，这一版没有它的实现，这种形状的请求发不出去（这一版认得 ${familyNames().join("、")}）`,
      { entity: "model", modelId: found.model.id, family },
    );
  }
  return {
    modelId: found.model.id,
    model: new Constructor({
      /**
       * 两格分开交：`id` 是配置里那条模型的 id（内核写进 `Message.modelId`、凭证归属按它判），
       * `wireName` 是请求体里那个 `model`。合并成一格（修复前交的是 `modelName`）时，两条配置
       * id 不同、`modelName` 相同的模型会被当成同一台：`vslice` 第十段那两条（`vslice-model-a` /
       * `vslice-model-b`，出网名同为 `fake-model`）之间换模型之后，旧模型的凭证照样回传。
       */
      id: found.model.id,
      wireName: found.model.modelName,
      declaration: declarationOf(found.model),
      baseUrl: found.endpoint.baseUrl,
      apiKey: found.endpoint.apiKey,
      // `file_id` 是端点维度的资源：查那一张表要的是这一台端点的 id，不是模型的 id
      endpointId: found.endpoint.id,
      /**
       * 端点上那两格：用户手写的头与会话标识那一条。两者都交给模型自己去拼，次序也只有一处
       * （`ChatCompletionsModel.wireHeaders`，与旧版 `createModel.ts:135-145` 同一份）
       */
      headers: found.endpoint.headers,
      ...(found.endpoint.providerSessionHeader === undefined
        ? {}
        : { providerSessionHeader: found.endpoint.providerSessionHeader }),
      providerSessionId: providerSession,
      // 出网那一格：根上那一份（`AppDeps.fetch`）交给造出来的这一台模型
      fetch: app.fetch,
      /**
       * 图片块出网要的那两口，直接指向素材域的两处内存状态。两个方法都是同步的：
       * 方言在拼请求体那一拍里没有 await，出网路上也不做 IO（唤醒时已经装好了）。
       */
      assets: {
        fileIdOf: (assetId, endpointId) => app.assets.fileIdOf(assetId, endpointId),
        contentOf: (assetId) => {
          const row = app.assets.get(assetId);
          if (row === undefined) return undefined;
          const bytes = app.assets.bytesOf(assetId);
          return bytes === undefined ? undefined : { bytes, mimeType: row.mime };
        },
      },
    }),
    params,
  };
}

/**
 * 这台模型此刻可选的思考档位 = 配置为它声明的档位 ∩ 内核那张封闭表（`REASONING_LEVELS`）。
 *
 * 两张表不是同一张，而这一格只有一件事是真的：既写得进行、又真的送得到端点。配置里声明一个
 * 内核认不出的名字（`turbo`）就是这一处的理由 —— 内核只认那七个值，`turbo` 永远发不出去，
 * 界面上却是一个能选中、选中之后什么都做不了的档。
 *
 * 交回两份：`declared` 是配置的原话（含内核不认的那些，拒绝时要用它说清该去改哪里），
 * `selectable` 是交集本身，按内核那张表的顺序。
 *
 * 写行时（`Sessions.checkedLevel`）按这一份严格拒绝，唤醒时（`paramsOf`）反过来容错：行上可能
 * 已经有一个早先写进去的坏值，一次请求少了档位远好于一段会话叫不醒。
 *
 * 收在这一处而不是会话域：`REASONING_LEVELS` 与 `paramsOf` 都在这一处，同一件事不留第二份实现。
 * 这里会出什么错：只在会话域拿配置那一张表核（修复前就是这样），行上于是能落下一个内核不认的
 * 档位，而这一段会话此后每一次唤醒都炸在 `paramsOf` 上。
 */
export interface SelectableLevels {
  /** 配置为这台模型声明的档位，原样交回：它可能含内核认不出的名字 */
  readonly declared: readonly string[];
  /** 交集：写进行并被接受的那些，在内核那张表的顺序上（给成 `string`：行上那一格是 `string`，比较时不用先收窄） */
  readonly selectable: readonly string[];
}

export function selectableLevelsOf(app: ModelDeps, modelId: string | null): SelectableLevels {
  // 行上没有模型（schema 允许 `null`）时与「模型没声明档位」同一条路：一个都不收
  const declared = modelId === null ? [] : (app.config.model(modelId)?.model.reasoningLevels ?? []);
  return {
    declared,
    selectable: REASONING_LEVELS.filter((known) => declared.includes(known)),
  };
}

/**
 * 这一段会话这一次请求该带什么参数：模型那一行的默认值（`defaultParams`）打底，会话行上的思考档位盖
 * 在上面。两份都是封闭语义，合的办法就是旧版那一个浅合并（`createModel.ts:42` 的 `mergeParams`：
 * 模型默认先铺、调用方那一份后盖）。
 *
 * 会话这一格压过模型默认，是因为它是用户这一刻的选择：出厂给 glm 那三条写过 `reasoningLevel: "max"`
 * （出厂清单里 glm 那三条各自的 `defaultParams`（`factory/index.ts`）），用户在行上选 `low` 就是 `low`。
 *
 * `null` 是「跟随定义」：档位一那一格不进 `params`，模型默认值原样带着。编一个缺省档会让每一段会话
 * 都发一个用户没选过的档，比不发更坏。
 *
 * 行上那一格必须在内核那张表里（`REASONING_LEVELS`），表外的值在这里**跳过这一格**，不抛：
 * 这是唤醒侧的那一半 —— 写行时 `Sessions.checkedLevel` 已经严格拒过一次，能走到这里的老值只有
 * 两种来路，修复之前写进去的，或者手改过的库。为一个档位把整段会话炸掉，代价是这段会话永远
 * 叫不醒；少带这一格只是这一次请求没有档位（模型默认值还在）。
 *
 * 跳过不等于静默丢弃：那一行 stderr 是两者的全部差别 —— 行上写着什么、内核认哪几个，都留在
 * 那里。不写这一行，界面按行上那一格画、请求里什么也没有，那正是这一格当初那个谎。
 */
export function paramsOf(
  thinkingLevel: string | null,
  found: ConfigModel | undefined,
  log: Log,
): ChatParams {
  const defaults = defaultsOf(found, log);
  if (thinkingLevel === null) return defaults;
  if (!isReasoningLevel(thinkingLevel)) {
    log.warn(
      `Cannot apply thinkingLevel "${thinkingLevel}" on session model "${found?.id ?? "none"}": the kernel takes ${REASONING_LEVELS.join(", ")}, so this request goes without reasoningLevel`,
    );
    return defaults;
  }
  return { ...defaults, reasoningLevel: thinkingLevel };
}

/**
 * 模型那一行的默认参数 → 内核那份封闭语义（`ChatParams`）里认得的那几格。
 *
 * 认的就是 `ChatParams` 自己那四格（`packages/core/src/Model.ts:50-57`）：`maxOutputTokens`（数）、
 * `reasoningLevel`（内核那七档之一）、`temperature`（数）、`stop`（字符串数组）。表外的键一律
 * **不进出网体**：配置里那一块是自由 JSON，把未知键原样铺进请求体，端点只会静默忽略，而本仓以后
 * 添了什么就会跟着飞出去（旧版不这么收：`mergeParams` 把 `defaultParams` 整块当 `ChatParams` 盖上去，
 * 类型靠配置那一侧的 `ModelDefinition.defaultParams` 保证，而本仓的配置是手写的 JSON）。
 *
 * 写错类型与认不出的键同一条处置：跳过这一格、记一行、别的格照带。不抛 —— 一格写错不该让这一段
 * 会话叫不醒（与 `paramsOf` 对档位那一格同一个方向）。
 * 这里会出什么错：不拦表外的键时，一个手写的 `provider_options` 会原样进请求体，而这一层看不出
 * 它到底有没有被端点收下。
 */
function defaultsOf(found: ConfigModel | undefined, log: Log): ChatParams {
  if (found === undefined) return {};
  const params: ChatParams = {};
  for (const [key, value] of Object.entries(found.defaultParams)) {
    if (key === "maxOutputTokens" || key === "temperature") {
      if (typeof value === "number" && Number.isFinite(value)) {
        if (key === "maxOutputTokens") params.maxOutputTokens = value;
        else params.temperature = value;
      } else ignoredParam(found, key, value, log);
      continue;
    }
    if (key === "reasoningLevel") {
      if (typeof value === "string" && isReasoningLevel(value)) params.reasoningLevel = value;
      else ignoredParam(found, key, value, log);
      continue;
    }
    if (key === "stop") {
      const stops = stringsOf(value);
      if (stops !== undefined) params.stop = stops;
      else ignoredParam(found, key, value, log);
      continue;
    }
    // 表外的键：不认，不进出网体
    ignoredParam(found, key, value, log);
  }
  return params;
}

/**
 * 一格默认参数没被采纳时的那一行：说的是哪个模型、哪一格、写了什么，以及内核认哪几格。
 * 不写这一行，「`defaultParams` 写了没效果」在界面上看不出来；写了这一行，查的人至少知道去改哪一格。
 */
function ignoredParam(found: ConfigModel, key: string, value: unknown, log: Log): void {
  log.warn(
    `Cannot apply defaultParams.${key} of model "${found.id}": the kernel takes maxOutputTokens (number), reasoningLevel (${REASONING_LEVELS.join(", ")}), temperature (number) and stop (string[]), so this request goes without it (wrote ${describeValue(value)})`,
  );
}

/** 一个参数值在日志里的读法：JSON 那一形，过长的截一段（不把整块历史意外打出来） */
function describeValue(value: unknown): string {
  let written: string;
  try {
    written = JSON.stringify(value) ?? String(value);
  } catch {
    return typeof value;
  }
  return written.length <= 60 ? written : `${written.slice(0, 60)}…`;
}

/** 一格出网值的字符串数组：有一格不是字符串就整格作废（半截 `stop` 比没有更坏） */
function stringsOf(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const strings: string[] = [];
  for (const one of value) {
    if (typeof one !== "string") return undefined;
    strings.push(one);
  }
  return strings;
}

/**
 * 这一档内核认不认：行上那一格是 `string`，内核那一格是封闭集合，收窄只有这一处。
 * 逐个比而不是 `includes`：那张表是 `as const` 的元组，宽成 `string[]` 才用得上 `includes`，
 * 而这里不需要为一次比较动类型。
 */
function isReasoningLevel(level: string): level is ReasoningLevel {
  return REASONING_LEVELS.some((known) => known === level);
}

/**
 * 一名模型的事实（`declaration`）。
 *
 * 四格各有各的来处，判据照旧版 `models/declaration.ts:14-35`：
 * - `contextWindow` / `maxOutputTokens`：配置同名的两格，没写就没有（`ConfigModel` 只收正数）；
 * - `reasoning.levels`：配置那句 `reasoningLevels` 原话。含内核不认的名字也原样带着 ——
 *   「这一档发不发得出去」是 `selectableLevelsOf` 那个交集的判据，不是这一格的；
 * - `reasoningVisibility`：配置同名那一格（三个值之一，写坏了当没写）。
 *
 * `input` 与旧版差一格：旧版在端点声明了 Files API 时再加一格 `file`（`declaration.ts:16-18`），这里
 * 没加。这一格不是纯事实记录，它决定装配时哪些工具出现（`workspace/Assembly.ts:180` 按
 * `requiresModelInput` 筛）：今天只有 `ViewImageTool` 用了它（要 `image`），加 `file` 在今天是空转，
 * 但哪天有一把工具要 `file`，那一行就会默默决定它在哪些端点上出现。要改那一格是另一件事。
 *
 * `tools` 一律 true：配置里没有一格说「这条模型不会发工具调用」，要真值得让定义域多读一格
 * （写成 false，工具面上那几把在每一段会话里都不出现，而配置里明明能用）。
 *
 * 今天内核没有一处按这几格做数值判断，所以补上它们不改任何请求；它们补的是「配置写了、
 * 内核有这一格、而没人填」这个缺口。
 */
function declarationOf(model: ConfigModel): ModelDeclaration {
  return {
    ...(model.contextWindow === undefined ? {} : { contextWindow: model.contextWindow }),
    ...(model.maxOutputTokens === undefined ? {} : { maxOutputTokens: model.maxOutputTokens }),
    input: model.vision ? ["text", "image"] : ["text"],
    tools: true,
    ...(model.reasoningLevels.length === 0
      ? {}
      : { reasoning: { levels: model.reasoningLevels as ReasoningLevel[] } }),
    ...(model.reasoningVisibility === undefined
      ? {}
      : { reasoningVisibility: model.reasoningVisibility }),
  };
}
