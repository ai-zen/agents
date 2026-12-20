import type { App } from "../../app/App.js";
import {
  definitionOrThrow,
  definitionToAdd,
  definitionToReset,
  definitionToUpdate,
  type PendingDefinition,
} from "./edits.js";
import { reloadDefinition } from "./reload.js";

export type DefinitionWriteDeps = Pick<
  App,
  | "definitions"
  | "config"
  | "seed"
  | "store"
  | "rows"
  | "settings"
  | "workspaces"
  | "sessions"
  | "notices"
  | "events"
  | "log"
  | "translator"
>;

export async function createDefinition(
  app: DefinitionWriteDeps,
  definition: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  return await rewritten(app, definitionToAdd(app, definition), undefined);
}

export async function updateDefinition(
  app: DefinitionWriteDeps,
  agentId: string,
  change: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const before = definitionOrThrow(app, agentId);
  return await rewritten(app, definitionToUpdate(app, agentId, change), before);
}

export async function removeDefinition(app: DefinitionWriteDeps, agentId: string): Promise<void> {
  definitionOrThrow(app, agentId);
  await app.definitions.write(agentId, undefined);
  await clearDefaultAgent(app, agentId);
}

export async function resetDefinition(
  app: DefinitionWriteDeps,
  agentId: string,
): Promise<Record<string, unknown>> {
  const pending = definitionToReset(app, agentId);
  const before = app.definitions.document(agentId);
  return await rewritten(app, pending, before);
}

async function clearDefaultAgent(app: DefinitionWriteDeps, agentId: string): Promise<void> {
  if (app.settings.defaultAgent === agentId) await app.settings.reset("defaultAgent");
  for (const workspace of app.workspaces.list()) {
    const scope = await app.settings.forCwd(workspace.cwd);
    if (scope.defaultAgent === agentId) await scope.reset("defaultAgent");
  }
}

async function rewritten(
  app: DefinitionWriteDeps,
  pending: PendingDefinition,
  before: Record<string, unknown> | undefined,
): Promise<Record<string, unknown>> {
  const document = await app.definitions.write(pending.id, pending.document);
  if (before === undefined || JSON.stringify(document) !== JSON.stringify(before)) {
    await reloadDefinition(app, pending.id);
  }
  return document;
}
