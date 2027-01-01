import { REASONING_LEVELS } from "@ai-zen/agents-core";
import { passThrough, type Translator } from "../../app/translator/index.js";

import type { SessionConfigOption } from "@agentclientprotocol/sdk/experimental/v2";

import { invalidParams } from "./failures.js";
import { recordOf } from "./record.js";
import { SessionScoped } from "./scoped.js";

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
  const record = recordOf(row) ?? {};
  const model_id = record["model_id"];
  const reasoning_level = record["reasoning_level"];
  return {
    model_id: typeof model_id === "string" && model_id !== "" ? model_id : null,
    reasoning_level:
      typeof reasoning_level === "string" && reasoning_level !== "" ? reasoning_level : null,
  };
}

export function sessionConfigFactsOf(update: unknown): SessionConfigFacts | undefined {
  const record = recordOf(update);
  if (record === undefined || record["sessionUpdate"] !== "_session") return undefined;
  const row = recordOf(record["session"]);
  return row === undefined ? undefined : configFactsOf(row);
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
    name: t("Model"),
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
      name: t("Model default"),
      description: t("Use the reasoning level the model's own defaults set"),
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
    name: t("Thinking"),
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

export type ConfigChoice =
  { readonly model_id: string } | { readonly reasoning_level: string | null };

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
      t('Unknown config option {configId}: this agent has "{model}" and "{thinking}"', {
        configId: JSON.stringify(configId),
        model: MODEL_CONFIG_ID,
        thinking: THINKING_CONFIG_ID,
      }),
    );
  }
  if (request.type !== "id") {
    throw invalidParams(
      t(
        'Cannot set config option "{configId}": this agent takes {"type":"id"} values only, not {kind}',
        {
          configId,
          kind: JSON.stringify(request.type),
        },
      ),
    );
  }
  const id = request.value;
  if (typeof id !== "string" || id === "") {
    throw invalidParams(
      t('Cannot set config option "{configId}": the value has to be a non-empty value id', {
        configId,
      }),
    );
  }
  if (configId === MODEL_CONFIG_ID) return { model_id: id };
  return { reasoning_level: id === DEFAULT_THINKING_VALUE ? null : id };
}

export class ConfigOptionStates extends SessionScoped<{
  readonly facts: SessionConfigFacts;
  readonly table: string;
}> {
  unchanged(session_id: string, facts: SessionConfigFacts): boolean {
    const last = this.get(session_id);
    return last !== undefined && factsKeyOf(last.facts) === factsKeyOf(facts);
  }

  advance(
    session_id: string,
    facts: SessionConfigFacts,
    options: readonly SessionConfigOption[],
  ): boolean {
    const table = JSON.stringify(options);
    const last = this.get(session_id);
    this.set(session_id, { facts, table });
    return last === undefined || last.table !== table;
  }

  factsOf(session_id: string): SessionConfigFacts | undefined {
    return this.get(session_id)?.facts;
  }
}

function factsKeyOf(facts: SessionConfigFacts): string {
  return `${facts.model_id ?? ""}\u0000${facts.reasoning_level ?? ""}`;
}
