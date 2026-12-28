import { REASONING_LEVELS } from "@ai-zen/agents-core";
import { passThrough, type Translator } from "../../app/translator/index.js";

import type { SessionConfigOption } from "@agentclientprotocol/sdk/experimental/v2";

import { invalidParams } from "./failures.js";

export const MODEL_CONFIG_ID = "model";
export const THINKING_CONFIG_ID = "thinking";

export const DEFAULT_THINKING_VALUE = "default";

export interface SessionConfigFacts {
  readonly model_id: string | null;

  readonly reasoning_level: string | null;
}

export interface ConfigModelRow {
  readonly id?: unknown;
  readonly name?: unknown;
  readonly reasoning_levels?: unknown;

  readonly context_window?: unknown;
}

export function configFactsOf(row: unknown): SessionConfigFacts {
  const record = typeof row === "object" && row !== null ? (row as Record<string, unknown>) : {};
  const model_id = record["model_id"];
  const reasoning_level = record["reasoning_level"];
  return {
    model_id: typeof model_id === "string" && model_id !== "" ? model_id : null,
    reasoning_level: typeof reasoning_level === "string" && reasoning_level !== "" ? reasoning_level : null,
  };
}

export function sessionConfigFactsOf(update: unknown): SessionConfigFacts | undefined {
  if (typeof update !== "object" || update === null) return undefined;
  const record = update as Record<string, unknown>;
  if (record["sessionUpdate"] !== "_session") return undefined;
  const row = record["session"];
  if (typeof row !== "object" || row === null) return undefined;
  return configFactsOf(row);
}

export function configOptionsOf(
  facts: SessionConfigFacts,
  models: readonly ConfigModelRow[],
  t: Translator = passThrough,
): SessionConfigOption[] {
  const options: SessionConfigOption[] = [];
  const model = modelOptionOf(facts, models, t);
  if (model !== undefined) options.push(model);
  options.push(thinkingOptionOf(facts, models, t));
  return options;
}

function modelOptionOf(
  facts: SessionConfigFacts,
  models: readonly ConfigModelRow[],
  t: Translator,
): SessionConfigOption | undefined {
  const current = facts.model_id;
  if (current === null) return undefined;
  const listed: { value: string; name: string }[] = [];
  for (const row of models) {
    if (typeof row.id !== "string" || row.id === "") continue;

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
    name: t("模型"),
    category: "model",
    currentValue: current,
    options,
  };
}

function thinkingOptionOf(
  facts: SessionConfigFacts,
  models: readonly ConfigModelRow[],
  t: Translator,
): SessionConfigOption {
  const levels = levelsOf(facts.model_id, models);
  const options: { value: string; name: string; description?: string }[] = [
    {
      value: DEFAULT_THINKING_VALUE,
      name: t("模型默认"),
      description: t("采用模型自带默认值设定的思考强度"),
    },
  ];
  const current = facts.reasoning_level ?? DEFAULT_THINKING_VALUE;

  if (current !== DEFAULT_THINKING_VALUE && !levels.includes(current)) {
    options.push({ value: current, name: current });
  }
  for (const level of levels) options.push({ value: level, name: level });
  return {
    type: "select",
    configId: THINKING_CONFIG_ID,
    name: t("思考强度"),
    category: "thought_level",
    currentValue: current,
    options,
  };
}

function levelsOf(model_id: string | null, models: readonly ConfigModelRow[]): readonly string[] {
  if (model_id === null) return [];
  const row = models.find((one) => one.id === model_id);
  const declared = Array.isArray(row?.reasoning_levels) ? row.reasoning_levels : [];
  return REASONING_LEVELS.filter((known) => declared.includes(known));
}

export type ConfigChoice = { readonly model_id: string } | { readonly reasoning_level: string | null };

export function configChoiceOf(
  request: {
    readonly configId?: unknown;
    readonly type?: unknown;
    readonly value?: unknown;
  },
  t: Translator = passThrough,
): ConfigChoice {
  const configId = request.configId;
  if (configId !== MODEL_CONFIG_ID && configId !== THINKING_CONFIG_ID) {
    throw invalidParams(
      t("未知的配置项 {configId}：本 agent 只有「{model}」与「{thinking}」", {
        configId: JSON.stringify(configId),
        model: MODEL_CONFIG_ID,
        thinking: THINKING_CONFIG_ID,
      }),
    );
  }
  if (request.type !== "id") {
    throw invalidParams(
      t('无法设置配置项「{configId}」：本 agent 只接受 {"type":"id"} 形式的值，不接受 {kind}', {
        configId,
        kind: JSON.stringify(request.type),
      }),
    );
  }
  const id = request.value;
  if (typeof id !== "string" || id === "") {
    throw invalidParams(t("无法设置配置项「{configId}」：值必须是一个非空的取值 id", { configId }));
  }
  if (configId === MODEL_CONFIG_ID) return { model_id: id };
  return { reasoning_level: id === DEFAULT_THINKING_VALUE ? null : id };
}

export class ConfigOptionStates {
  private readonly sent = new Map<
    string,
    { readonly facts: SessionConfigFacts; readonly table: string }
  >();

  unchanged(session_id: string, facts: SessionConfigFacts): boolean {
    const last = this.sent.get(session_id);
    return last !== undefined && factsKeyOf(last.facts) === factsKeyOf(facts);
  }

  advance(
    session_id: string,
    facts: SessionConfigFacts,
    options: readonly SessionConfigOption[],
  ): boolean {
    const table = JSON.stringify(options);
    const last = this.sent.get(session_id);
    this.sent.set(session_id, { facts, table });
    return last === undefined || last.table !== table;
  }

  factsOf(session_id: string): SessionConfigFacts | undefined {
    return this.sent.get(session_id)?.facts;
  }

  forget(session_id: string): void {
    this.sent.delete(session_id);
  }

  clear(): void {
    this.sent.clear();
  }
}

function factsKeyOf(facts: SessionConfigFacts): string {
  return `${facts.model_id ?? ""}\u0000${facts.reasoning_level ?? ""}`;
}
