import { REASONING_LEVELS } from "@ai-zen/agents-core";
import type { ChatParams, Model, ModelDeclaration, ReasoningLevel } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import type { Log } from "../../app/ports.js";
import { passThrough, type Translator } from "../../app/translator/index.js";
import type { TextModelRow } from "./records.js";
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

  const reasoning_level =
    request.session_reasoning_level !== null && request.session_reasoning_level !== undefined
      ? request.session_reasoning_level
      : (definition?.model_params.reasoning_level ?? null);
  if (session_model_id !== null) {
    return at(
      app,
      app.translator.t('the model named by the session, "{model_id}"', {
        model_id: session_model_id,
      }),
      session_model_id,
      reasoning_level,
      request.provider_session_id,
    );
  }

  if (agent_id !== null && definition === undefined) {
    throw new HostError(
      "agent-missing",
      app.translator.t(
        'Cannot resolve a model for this session: the data root has no agent definition with id "{agent_id}"',
        {
          agent_id,
        },
      ),
      { entity: "agent", agent_id },
    );
  }
  if (definition !== undefined && definition.model_id !== null) {
    return at(
      app,
      app.translator.t('the model bound by agent definition "{agent_id}"', {
        agent_id: agent_id ?? "",
      }),
      definition.model_id,
      reasoning_level,
      request.provider_session_id,
    );
  }

  const fallback = (request.settings ?? app.settings).default_model;
  if (fallback !== null) {
    return at(
      app,
      app.translator.t("default_model in the configuration"),
      fallback,
      reasoning_level,
      request.provider_session_id,
    );
  }

  const missing =
    agent_id === null
      ? app.translator.t(
          "Cannot resolve a model for this session: the session names no model id, no agent was named either, and the configuration has no default_model either",
        )
      : app.translator.t(
          'Cannot resolve a model for this session: the session names no model id, agent definition "{agent_id}" names no model_id either, and the configuration has no default_model either',
          { agent_id },
        );
  throw new HostError("model-missing", missing, { entity: "model" });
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
        'Cannot use {source}: the configuration has no model with id "{model_id}", or the endpoint that model belongs to has no base_url',
        { source, model_id },
      ),
      { entity: "model", model_id },
    );
  }

  const params = paramsOf(reasoning_level, found.model, app.log, app.translator.t);

  const providerSession = provider_session_id ?? `az-${app.ids.next()}`;

  const family = familyOf(found.model.family);
  const Constructor = MODEL_FAMILIES[family];

  if (Constructor === undefined) {
    throw new HostError(
      "model-family-unsupported",
      app.translator.t(
        'Cannot use {source}: model "{model_id}" has family "{family}", which this version does not support, so this kind of request cannot be sent (this version supports {families})',
        {
          source,
          model_id: found.model.id,
          family,
          families: familyNames().join(app.translator.t(", ")),
        },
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

      assets: app.assets,
    }),
    params,
  };
}

export interface SelectableLevels {
  readonly declared: readonly string[];

  readonly selectable: readonly string[];
}

export function selectableLevelsOf(app: ModelDeps, model_id: string | null): SelectableLevels {
  const declared =
    model_id === null ? [] : (app.models.model(model_id)?.model.reasoning_levels ?? []);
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
        'Cannot apply reasoning_level "{level}" on session model "{model_id}": the kernel takes {allowed} only, so this request goes without reasoning_level',
        {
          model_id: found?.id ?? "none",
          level: reasoning_level,
          allowed: REASONING_LEVELS.join(t(", ")),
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
      'Cannot apply default_params.{key} of model "{model_id}": the kernel takes max_output_tokens (number), reasoning_level ({allowed}), temperature (number) and stop (string[]), so this request goes without it (wrote {wrote})',
      {
        model_id: found.id,
        key,
        allowed: REASONING_LEVELS.join(t(", ")),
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
    ...(model.max_output_tokens === undefined
      ? {}
      : { max_output_tokens: model.max_output_tokens }),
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
