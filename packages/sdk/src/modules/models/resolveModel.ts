import { randomUUID } from "node:crypto";

import { REASONING_LEVELS } from "@ai-zen/agents-core";
import type { ChatParams, Model, ModelDeclaration, ReasoningLevel } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import type { Log } from "../../app/ports.js";
import { type ConfigModel } from "../config/Config.js";
import { HostError } from "../../link/hostError.js";
import { MODEL_FAMILIES, familyNames, familyOf } from "./registry.js";
import type { SettingsView } from "../settings/Settings.js";

export type ModelDeps = Pick<App, "config" | "settings" | "definitions" | "assets" | "log" | "fetch">;

export interface ModelRequest {

  readonly sessionModelId?: string | null;

  readonly sessionThinkingLevel?: string | null;

  readonly agentId?: string | null;

  readonly providerSessionId?: string;

  readonly settings?: SettingsView;
}

export interface ResolvedModel {

  readonly modelId: string;
  readonly model: Model;

  readonly params: ChatParams;
}

export function resolveModel(app: ModelDeps, request: ModelRequest): ResolvedModel {
  const sessionModelId = request.sessionModelId ?? null;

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

export function modelById(
  app: ModelDeps,
  modelId: string,
  source: string,
  thinkingLevel: string | null = null,
  providerSessionId?: string,
): ResolvedModel {
  return at(app, source, modelId, thinkingLevel, providerSessionId);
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
      "invalid-params",
      "model-missing",
      `用不了${source}：配置里没有 id 为「${modelId}」的模型，或者它所在的端点没有 baseUrl`,
      { entity: "model", modelId },
    );
  }

  const params = paramsOf(thinkingLevel, found.model, app.log);

  const providerSession = providerSessionId ?? newProviderSessionId();

  const family = familyOf(found.model.family);
  const Constructor = MODEL_FAMILIES[family];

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

    ignoredParam(found, key, value, log);
  }
  return params;
}

function ignoredParam(found: ConfigModel, key: string, value: unknown, log: Log): void {
  log.warn(
    `Cannot apply defaultParams.${key} of model "${found.id}": the kernel takes maxOutputTokens (number), reasoningLevel (${REASONING_LEVELS.join(", ")}), temperature (number) and stop (string[]), so this request goes without it (wrote ${describeValue(value)})`,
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

function newProviderSessionId(): string {
  return `az-${randomUUID()}`;
}
