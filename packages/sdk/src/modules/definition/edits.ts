import { AgentNS } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import { asRecord, textOf } from "../../app/document.js";
import { HostError } from "../../app/errors.js";
import { listModels } from "../models/catalog.js";
import { dimensionSchema } from "./Permissions.js";
import { isAgentId } from "./Definitions.js";

export type DefinitionEditDeps = Pick<App, "definitions" | "config" | "seed" | "store" | "rows">;

export interface PendingDefinition {
  readonly id: string;
  readonly document: Record<string, unknown>;
}

export function definitionOrThrow(app: DefinitionEditDeps, id: string): Record<string, unknown> {
  const document = app.definitions.document(id);
  if (document === undefined) throw agentMissing(id);
  return document;
}

export function definitionToAdd(
  app: DefinitionEditDeps,
  definition: Record<string, unknown>,
): PendingDefinition {
  const now = new Date().toISOString();

  const document = validated(app, { ...definition, createdAt: now, updatedAt: now, custom: true });
  const id = textOf(document.id) ?? "";

  if (app.definitions.document(id) !== undefined) {
    throw new HostError(
      "invalid-params",
      "agent-exists",
      `已存在 id 为「${id}」的助手定义：如需修改，请使用 update`,
      { entity: "agentDefinition", agentDefinitionId: id },
    );
  }
  return { id, document };
}

export function definitionToUpdate(
  app: DefinitionEditDeps,
  id: string,
  change: Record<string, unknown>,
): PendingDefinition {
  const current = definitionOrThrow(app, id);

  const patch: Record<string, unknown> = { ...change };
  if ("id" in patch) {
    if (textOf(patch.id) !== id) throw agentIdImmutable(id, patch.id);

    delete patch.id;
  }

  const merged: Record<string, unknown> = { ...current, ...patch, id };
  const next = validated(app, {
    ...merged,
    custom: true,
    updatedAt: new Date().toISOString(),
  });

  if (withoutTimestamps(merged) === withoutTimestamps(current)) return { id, document: current };
  return { id, document: next };
}

export function definitionToReset(app: DefinitionEditDeps, id: string): PendingDefinition {
  const factory = id === app.seed.agent.id ? app.seed.agent : undefined;
  if (factory === undefined) throw agentNotInCatalog(id);

  const current = app.definitions.document(id);
  const now = new Date().toISOString();
  return {
    id,
    document: {
      ...factory,

      custom: false,

      createdAt: textOf(current?.createdAt) ?? now,
      updatedAt: now,
    },
  };
}

function validated(
  app: DefinitionEditDeps,
  document: Record<string, unknown>,
): Record<string, unknown> {
  const id = textOf(document.id);
  if (id === undefined || !isAgentId(id)) {
    throw new HostError(
      "invalid-params",
      "agent-id-invalid",
      `「${String(document.id ?? "")}」不能作为助手定义 id：id 同时用作文件名（agents/<id>.json），只能包含字母、数字、点、下划线和连字符，且不能以点、下划线或连字符开头`,
      { entity: "agentDefinition", agentDefinitionId: document.id },
    );
  }

  if (
    !Array.isArray(document.messages) ||
    !document.messages.some((message) => asRecord(message).role === AgentNS.Role.System)
  ) {
    throw new HostError(
      "invalid-params",
      "agent-system-message-missing",
      `助手定义「${id}」的模板中至少需要一条 role 为 system 的消息：缺少该消息时，定义没有系统提示词`,
      { entity: "agentDefinition", agentDefinitionId: id },
    );
  }

  if (document.permissions !== undefined && document.permissions !== null) {
    const permissions = asRecord(document.permissions);
    for (const dimension of dimensionSchema.options) {
      const cell = permissions[dimension];
      if (cell === undefined) continue;

      const rule = asRecord(cell);
      const allow = rule.allow;
      const deny = rule.deny;

      if ((allow === undefined) === (deny === undefined)) {
        throw new HostError(
          "invalid-params",
          "agent-permission-ambiguous",
          `助手定义「${id}」的 ${dimension} 权限只能填写 { allow: [...] } 或 { deny: [...] } 其中之一：两者不能同时给出，也不能都不给出`,
          { entity: "agentDefinition", agentDefinitionId: id, dimension },
        );
      }

      const names = allow ?? deny;
      if (!Array.isArray(names) || names.some((name) => typeof name !== "string")) {
        throw new HostError(
          "invalid-params",
          "agent-permission-names",
          `助手定义「${id}」的 ${dimension} 权限必须是名称列表（字符串数组）`,
          { entity: "agentDefinition", agentDefinitionId: id, dimension },
        );
      }
    }
  }

  const modelId = textOf(document.modelId);
  if (modelId !== undefined && !listModels(app).some((row) => textOf(row.id) === modelId)) {
    throw new HostError(
      "invalid-params",
      "agent-model-missing",
      `配置中没有 id 为「${modelId}」的模型`,
      { entity: "model", modelId },
    );
  }

  for (const cells of app.rows.claims("definition")) cells.checkFile?.(document);

  return document;
}

function withoutTimestamps(document: Record<string, unknown>): string {
  const { createdAt: _createdAt, updatedAt: _updatedAt, ...rest } = document;
  return JSON.stringify(rest);
}

function agentMissing(id: string): HostError {
  return new HostError(
    "not-found",
    "agent-missing",
    `数据根上没有 id 为「${id}」的助手定义：agents/${id}.json 不存在`,
    { entity: "agentDefinition", agentDefinitionId: id },
  );
}

function agentNotInCatalog(id: string): HostError {
  return new HostError(
    "not-found",
    "agent-not-in-catalog",
    `「${id}」不是当前版本出厂内置的助手定义：没有可恢复的出厂定义`,
    { entity: "agentDefinition", agentDefinitionId: id },
  );
}

function agentIdImmutable(id: string, next: unknown): HostError {
  return new HostError(
    "invalid-params",
    "agent-id-immutable",
    `助手定义「${id}」的 id 不能修改：默认项、会话行和其他定义中的权限名单都按 id 引用它，改名会同时改变这些引用`,
    { entity: "agentDefinition", agentDefinitionId: id, nextId: next },
  );
}
