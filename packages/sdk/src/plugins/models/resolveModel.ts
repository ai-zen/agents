import { REASONING_LEVELS } from "@ai-zen/agents-core";
import type { ChatParams, Model, ModelDeclaration, ReasoningLevel } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import type { Ids, Log } from "../../app/ports.js";
import { passThrough, type Translator } from "../../app/translator/index.js";
import type { TextModelRow } from "./records.js";
import type { AgentDefinition } from "../agents/records.js";
import { HostError } from "../../app/errors.js";
import { MODEL_FAMILIES, familyNames, familyOf } from "./registry.js";
import type { SettingsReads } from "../settings/Settings.js";

export type ModelDeps = Pick<
  App,
  "models" | "settings" | "agents" | "assets" | "log" | "translator" | "fetch" | "ids"
>;

export interface ModelRequest {
  readonly session_model_id?: string | null;

  readonly session_reasoning_level?: string | null;

  readonly agent_id?: string | null;

  readonly provider_session_id?: string;

  readonly settings?: SettingsReads;
}

export interface ResolvedModel {
  readonly model_id: string;
  readonly model: Model;

  readonly params: ChatParams;
}

export function resolveModel(app: ModelDeps, request: ModelRequest): ResolvedModel {
  const session_model_id = request.session_model_id ?? null;
  const agent_id = request.agent_id ?? null;
  const definition = agent_id === null ? undefined : app.agents.get(agent_id);

  const reasoning_level = thinkingLevelWith(definition, request.session_reasoning_level);
  if (session_model_id !== null) {
    return at(
      app,
      app.translator.t("会话指定的模型「{model_id}」", { model_id: session_model_id }),
      session_model_id,
      reasoning_level,
      request.provider_session_id,
    );
  }

  if (agent_id !== null && definition === undefined) {
    throw new HostError(
      "agent-missing",
      app.translator.t("无法为该会话解析模型：数据根上没有 id 为「{agent_id}」的助手定义", {
        agent_id,
      }),
      { entity: "agent", agent_id },
    );
  }
  if (definition !== undefined && definition.model_id !== null) {
    return at(
      app,
      app.translator.t("助手定义「{agent_id}」绑定的模型", { agent_id: agent_id ?? "" }),
      definition.model_id,
      reasoning_level,
      request.provider_session_id,
    );
  }

  const fallback = (request.settings ?? app.settings).default_model;
  if (fallback !== null) {
    return at(
      app,
      app.translator.t("配置中的 default_model"),
      fallback,
      reasoning_level,
      request.provider_session_id,
    );
  }

  const missed = [
    app.translator.t("会话未指定模型 id"),
    agent_id === null
      ? app.translator.t("也未指定助手")
      : app.translator.t("助手定义「{agent_id}」也没有指定 model_id", { agent_id }),
  ];
  throw new HostError(
    "model-missing",
    app.translator.t("无法为该会话解析模型：{reasons}，且配置中也没有 default_model", {
      reasons: missed.join(app.translator.t("，")),
    }),
    { entity: "model" },
  );
}

export function modelById(
  app: ModelDeps,
  model_id: string,
  source: string,
  reasoning_level: string | null = null,
  provider_session_id?: string,
): ResolvedModel {
  return at(app, source, model_id, reasoning_level, provider_session_id);
}

export function effectiveThinkingLevel(
  app: Pick<ModelDeps, "agents">,
  agent_id: string | null | undefined,
  session_reasoning_level: string | null | undefined,
): string | null {
  if (session_reasoning_level !== null && session_reasoning_level !== undefined)
    return session_reasoning_level;
  if (agent_id === null || agent_id === undefined) return null;
  return app.agents.get(agent_id)?.model_params.reasoning_level ?? null;
}

function thinkingLevelWith(
  definition: AgentDefinition | undefined,
  session_reasoning_level: string | null | undefined,
): string | null {
  if (session_reasoning_level !== null && session_reasoning_level !== undefined)
    return session_reasoning_level;
  return definition?.model_params.reasoning_level ?? null;
}

function at(
  app: ModelDeps,
  source: string,
  model_id: string,
  reasoning_level: string | null,
  provider_session_id: string | undefined,
): ResolvedModel {
  const found = app.models.model(model_id);
  if (found === undefined) {
    throw new HostError(
      "model-missing",
      app.translator.t(
        "无法使用{source}：配置中没有 id 为「{model_id}」的模型，或该模型所在端点缺少 base_url",
        { source, model_id },
      ),
      { entity: "model", model_id },
    );
  }

  const params = paramsOf(reasoning_level, found.model, app.log, app.translator.t);

  const providerSession = provider_session_id ?? newProviderSessionId(app.ids);

  const family = familyOf(found.model.family);
  const Constructor = MODEL_FAMILIES[family];

  if (Constructor === undefined) {
    throw new HostError(
      "model-family-unsupported",
      app.translator.t(
        "无法使用{source}：模型「{model_id}」的 family 为「{family}」，当前版本不支持该类型，无法发送此类请求（当前版本支持 {families}）",
        { source, model_id: found.model.id, family, families: familyNames().join("、") },
      ),
      { entity: "model", model_id: found.model.id, family },
    );
  }
  return {
    model_id: found.model.id,
    model: new Constructor({
      id: found.model.id,
      wireName: found.model.model_name,
      declaration: declarationOf(found.model),
      base_url: found.endpoint.base_url,
      api_key: found.endpoint.api_key,

      endpoint_id: found.endpoint.id,

      headers: found.endpoint.headers,
      ...(found.endpoint.provider_session_header === undefined
        ? {}
        : { provider_session_header: found.endpoint.provider_session_header }),
      provider_session_id: providerSession,

      fetch: app.fetch,

      t: app.translator.t,

      assets: {
        fileIdOf: (asset_id, endpoint_id) => app.assets.fileIdOf(asset_id, endpoint_id),
        contentOf: async (asset_id) => {
          const row = app.assets.get(asset_id);
          if (row === undefined) return undefined;
          const bytes = await app.assets.bytesOf(asset_id);
          return bytes === undefined ? undefined : { bytes, mime_type: row.mime };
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

export function selectableLevelsOf(app: ModelDeps, model_id: string | null): SelectableLevels {
  const declared = model_id === null ? [] : (app.models.model(model_id)?.model.reasoning_levels ?? []);
  return {
    declared,
    selectable: REASONING_LEVELS.filter((known) => declared.includes(known)),
  };
}

export function paramsOf(
  reasoning_level: string | null,
  found: TextModelRow | undefined,
  log: Log,
  t: Translator = passThrough,
): ChatParams {
  const defaults = defaultsOf(found, log, t);
  if (reasoning_level === null) return defaults;
  if (!isReasoningLevel(reasoning_level)) {
    log.warn(
      t(
        "无法为会话模型「{model_id}」应用 reasoning_level「{level}」：内核只收 {allowed} 之一，因此本次请求不带 reasoning_level",
        {
          model_id: found?.id ?? "none",
          level: reasoning_level,
          allowed: REASONING_LEVELS.join("、"),
        },
      ),
    );
    return defaults;
  }
  return { ...defaults, reasoning_level: reasoning_level };
}

function defaultsOf(found: TextModelRow | undefined, log: Log, t: Translator): ChatParams {
  if (found === undefined) return {};
  const params: ChatParams = {};
  for (const [key, value] of Object.entries(found.default_params)) {
    if (key === "max_output_tokens" || key === "temperature") {
      if (typeof value === "number" && Number.isFinite(value)) {
        if (key === "max_output_tokens") params.max_output_tokens = value;
        else params.temperature = value;
      } else ignoredParam(found, key, value, log, t);
      continue;
    }
    if (key === "reasoning_level") {
      if (typeof value === "string" && isReasoningLevel(value)) params.reasoning_level = value;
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
  found: TextModelRow,
  key: string,
  value: unknown,
  log: Log,
  t: Translator,
): void {
  log.warn(
    t(
      "无法应用模型「{model_id}」的 default_params.{key}：内核只收 max_output_tokens（数字）、reasoning_level（{allowed}）、temperature（数字）与 stop（字符串数组），因此本次请求不带它（写入的是 {wrote}）",
      {
        model_id: found.id,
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

function declarationOf(model: TextModelRow): ModelDeclaration {
  return {
    ...(model.context_window === undefined ? {} : { context_window: model.context_window }),
    ...(model.max_output_tokens === undefined ? {} : { max_output_tokens: model.max_output_tokens }),
    input: model.vision ? ["text", "image"] : ["text"],
    tools: true,
    ...(model.reasoning_levels.length === 0
      ? {}
      : { reasoning: { levels: model.reasoning_levels as ReasoningLevel[] } }),
    ...(model.reasoning_visibility === undefined
      ? {}
      : { reasoning_visibility: model.reasoning_visibility }),
  };
}

function newProviderSessionId(ids: Ids): string {
  return `az-${ids.next()}`;
}
