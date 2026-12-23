import { REASONING_LEVELS } from "@ai-zen/agents-core";
import type { ChatParams, Model, ModelDeclaration, ReasoningLevel } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import type { Ids, Log } from "../../app/ports.js";
import { passThrough, type Translator } from "../../app/translator/index.js";
import { type ConfigModel } from "../config/Config.js";
import type { AgentDefinition } from "../definitions/records.js";
import { HostError } from "../../app/errors.js";
import { MODEL_FAMILIES, familyNames, familyOf } from "./registry.js";
import type { SettingsReads } from "../settings/Settings.js";

export type ModelDeps = Pick<
  App,
  "config" | "settings" | "definitions" | "assets" | "log" | "translator" | "fetch" | "ids"
>;

export interface ModelRequest {
  readonly sessionModelId?: string | null;

  readonly sessionThinkingLevel?: string | null;

  readonly agentId?: string | null;

  readonly providerSessionId?: string;

  readonly settings?: SettingsReads;
}

export interface ResolvedModel {
  readonly modelId: string;
  readonly model: Model;

  readonly params: ChatParams;
}

export function resolveModel(app: ModelDeps, request: ModelRequest): ResolvedModel {
  const sessionModelId = request.sessionModelId ?? null;
  const agentId = request.agentId ?? null;
  const definition = agentId === null ? undefined : app.definitions.get(agentId);

  const thinkingLevel = thinkingLevelWith(definition, request.sessionThinkingLevel);
  if (sessionModelId !== null) {
    return at(
      app,
      app.translator.t("会话指定的模型「{modelId}」", { modelId: sessionModelId }),
      sessionModelId,
      thinkingLevel,
      request.providerSessionId,
    );
  }

  if (agentId !== null && definition === undefined) {
    throw new HostError(
      "agent-missing",
      app.translator.t("无法为该会话解析模型：数据根上没有 id 为「{agentId}」的助手定义", {
        agentId,
      }),
      { entity: "agent", agentId },
    );
  }
  if (definition !== undefined && definition.modelId !== null) {
    return at(
      app,
      app.translator.t("助手定义「{agentId}」绑定的模型", { agentId: agentId ?? "" }),
      definition.modelId,
      thinkingLevel,
      request.providerSessionId,
    );
  }

  const fallback = (request.settings ?? app.settings).defaultModel;
  if (fallback !== null) {
    return at(
      app,
      app.translator.t("配置中的 defaultModel"),
      fallback,
      thinkingLevel,
      request.providerSessionId,
    );
  }

  const missed = [
    app.translator.t("会话未指定模型 id"),
    agentId === null
      ? app.translator.t("也未指定助手")
      : app.translator.t("助手定义「{agentId}」也没有指定 modelId", { agentId }),
  ];
  throw new HostError(
    "model-missing",
    app.translator.t("无法为该会话解析模型：{reasons}，且配置中也没有 defaultModel", {
      reasons: missed.join(app.translator.t("，")),
    }),
    { entity: "model" },
  );
}

export function modelById(
  app: ModelDeps,
  modelId: string,
  source: string,
  thinkingLevel: string | null = null,
  providerSessionId?: string,
): ResolvedModel {
  return at(app, source, modelId, thinkingLevel, providerSessionId);
}

export function effectiveThinkingLevel(
  app: Pick<ModelDeps, "definitions">,
  agentId: string | null | undefined,
  sessionThinkingLevel: string | null | undefined,
): string | null {
  if (sessionThinkingLevel !== null && sessionThinkingLevel !== undefined)
    return sessionThinkingLevel;
  if (agentId === null || agentId === undefined) return null;
  return app.definitions.get(agentId)?.modelParams.reasoningLevel ?? null;
}

function thinkingLevelWith(
  definition: AgentDefinition | undefined,
  sessionThinkingLevel: string | null | undefined,
): string | null {
  if (sessionThinkingLevel !== null && sessionThinkingLevel !== undefined)
    return sessionThinkingLevel;
  return definition?.modelParams.reasoningLevel ?? null;
}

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
      "model-missing",
      app.translator.t(
        "无法使用{source}：配置中没有 id 为「{modelId}」的模型，或该模型所在端点缺少 baseUrl",
        { source, modelId },
      ),
      { entity: "model", modelId },
    );
  }

  const params = paramsOf(thinkingLevel, found.model, app.log, app.translator.t);

  const providerSession = providerSessionId ?? newProviderSessionId(app.ids);

  const family = familyOf(found.model.family);
  const Constructor = MODEL_FAMILIES[family];

  if (Constructor === undefined) {
    throw new HostError(
      "model-family-unsupported",
      app.translator.t(
        "无法使用{source}：模型「{modelId}」的 family 为「{family}」，当前版本不支持该类型，无法发送此类请求（当前版本支持 {families}）",
        { source, modelId: found.model.id, family, families: familyNames().join("、") },
      ),
      { entity: "model", modelId: found.model.id, family },
    );
  }
  return {
    modelId: found.model.id,
    model: new Constructor({
      id: found.model.id,
      wireName: found.model.modelName,
      declaration: declarationOf(found.model),
      baseUrl: found.endpoint.baseUrl,
      apiKey: found.endpoint.apiKey,

      endpointId: found.endpoint.id,

      headers: found.endpoint.headers,
      ...(found.endpoint.providerSessionHeader === undefined
        ? {}
        : { providerSessionHeader: found.endpoint.providerSessionHeader }),
      providerSessionId: providerSession,

      fetch: app.fetch,

      t: app.translator.t,

      assets: {
        fileIdOf: (assetId, endpointId) => app.assets.fileIdOf(assetId, endpointId),
        contentOf: async (assetId) => {
          const row = app.assets.get(assetId);
          if (row === undefined) return undefined;
          const bytes = await app.assets.bytesOf(assetId);
          return bytes === undefined ? undefined : { bytes, mimeType: row.mime };
        },
      },
    }),
    params,
  };
}

export interface SelectableLevels {
  readonly declared: readonly string[];

  readonly selectable: readonly string[];
}

export function selectableLevelsOf(app: ModelDeps, modelId: string | null): SelectableLevels {
  const declared = modelId === null ? [] : (app.config.model(modelId)?.model.reasoningLevels ?? []);
  return {
    declared,
    selectable: REASONING_LEVELS.filter((known) => declared.includes(known)),
  };
}

export function paramsOf(
  thinkingLevel: string | null,
  found: ConfigModel | undefined,
  log: Log,
  t: Translator = passThrough,
): ChatParams {
  const defaults = defaultsOf(found, log, t);
  if (thinkingLevel === null) return defaults;
  if (!isReasoningLevel(thinkingLevel)) {
    log.warn(
      t(
        "无法为会话模型「{modelId}」应用 thinkingLevel「{level}」：内核只收 {allowed} 之一，因此本次请求不带 reasoningLevel",
        {
          modelId: found?.id ?? "none",
          level: thinkingLevel,
          allowed: REASONING_LEVELS.join("、"),
        },
      ),
    );
    return defaults;
  }
  return { ...defaults, reasoningLevel: thinkingLevel };
}

function defaultsOf(found: ConfigModel | undefined, log: Log, t: Translator): ChatParams {
  if (found === undefined) return {};
  const params: ChatParams = {};
  for (const [key, value] of Object.entries(found.defaultParams)) {
    if (key === "maxOutputTokens" || key === "temperature") {
      if (typeof value === "number" && Number.isFinite(value)) {
        if (key === "maxOutputTokens") params.maxOutputTokens = value;
        else params.temperature = value;
      } else ignoredParam(found, key, value, log, t);
      continue;
    }
    if (key === "reasoningLevel") {
      if (typeof value === "string" && isReasoningLevel(value)) params.reasoningLevel = value;
      else ignoredParam(found, key, value, log, t);
      continue;
    }
    if (key === "stop") {
      const stops = stringsOf(value);
      if (stops !== undefined) params.stop = stops;
      else ignoredParam(found, key, value, log, t);
      continue;
    }

    ignoredParam(found, key, value, log, t);
  }
  return params;
}

function ignoredParam(
  found: ConfigModel,
  key: string,
  value: unknown,
  log: Log,
  t: Translator,
): void {
  log.warn(
    t(
      "无法应用模型「{modelId}」的 defaultParams.{key}：内核只收 maxOutputTokens（数字）、reasoningLevel（{allowed}）、temperature（数字）与 stop（字符串数组），因此本次请求不带它（写入的是 {wrote}）",
      {
        modelId: found.id,
        key,
        allowed: REASONING_LEVELS.join("、"),
        wrote: describeValue(value),
      },
    ),
  );
}

function describeValue(value: unknown): string {
  let written: string;
  try {
    written = JSON.stringify(value) ?? String(value);
  } catch {
    return typeof value;
  }
  return written.length <= 60 ? written : `${written.slice(0, 60)}…`;
}

function stringsOf(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const strings: string[] = [];
  for (const one of value) {
    if (typeof one !== "string") return undefined;
    strings.push(one);
  }
  return strings;
}

function isReasoningLevel(level: string): level is ReasoningLevel {
  return REASONING_LEVELS.some((known) => known === level);
}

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

function newProviderSessionId(ids: Ids): string {
  return `az-${ids.next()}`;
}
