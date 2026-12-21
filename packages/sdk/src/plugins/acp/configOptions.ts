import { REASONING_LEVELS } from "@ai-zen/agents-core";
import { passThrough, type Translator } from "../../modules/translator/index.js";

import type { SessionConfigOption } from "@agentclientprotocol/sdk/experimental/v2";

import { invalidParams } from "./failures.js";

export const MODEL_CONFIG_ID = "model";
export const THINKING_CONFIG_ID = "thinking";

export const DEFAULT_THINKING_VALUE = "default";

export interface SessionConfigFacts {
  readonly modelId: string | null;

  readonly thinkingLevel: string | null;
}

export interface ConfigModelRow {
  readonly id?: unknown;
  readonly name?: unknown;
  readonly reasoningLevels?: unknown;

  readonly contextWindow?: unknown;
}

export function configFactsOf(row: unknown): SessionConfigFacts {
  const record = typeof row === "object" && row !== null ? (row as Record<string, unknown>) : {};
  const modelId = record["modelId"];
  const thinkingLevel = record["thinkingLevel"];
  return {
    modelId: typeof modelId === "string" && modelId !== "" ? modelId : null,
    thinkingLevel: typeof thinkingLevel === "string" && thinkingLevel !== "" ? thinkingLevel : null,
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
  const current = facts.modelId;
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
  const levels = levelsOf(facts.modelId, models);
  const options: { value: string; name: string; description?: string }[] = [
    {
      value: DEFAULT_THINKING_VALUE,
      name: t("模型默认"),
      description: t("采用模型自带默认值设定的思考强度"),
    },
  ];
  const current = facts.thinkingLevel ?? DEFAULT_THINKING_VALUE;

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

function levelsOf(modelId: string | null, models: readonly ConfigModelRow[]): readonly string[] {
  if (modelId === null) return [];
  const row = models.find((one) => one.id === modelId);
  const declared = Array.isArray(row?.reasoningLevels) ? row.reasoningLevels : [];
  return REASONING_LEVELS.filter((known) => declared.includes(known));
}

export type ConfigChoice = { readonly modelId: string } | { readonly thinkingLevel: string | null };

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
  if (configId === MODEL_CONFIG_ID) return { modelId: id };
  return { thinkingLevel: id === DEFAULT_THINKING_VALUE ? null : id };
}

export class ConfigOptionStates {
  private readonly sent = new Map<
    string,
    { readonly facts: SessionConfigFacts; readonly table: string }
  >();

  unchanged(sessionId: string, facts: SessionConfigFacts): boolean {
    const last = this.sent.get(sessionId);
    return last !== undefined && factsKeyOf(last.facts) === factsKeyOf(facts);
  }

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

  factsOf(sessionId: string): SessionConfigFacts | undefined {
    return this.sent.get(sessionId)?.facts;
  }

  forget(sessionId: string): void {
    this.sent.delete(sessionId);
  }

  clear(): void {
    this.sent.clear();
  }
}

function factsKeyOf(facts: SessionConfigFacts): string {
  return `${facts.modelId ?? ""}\u0000${facts.thinkingLevel ?? ""}`;
}
