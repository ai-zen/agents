import { z } from "zod";

import type { App } from "../../app/App.js";
import {
  definitionOrThrow,
  definitionToAdd,
  definitionToReset,
  definitionToUpdate,
  type PendingDefinition,
} from "./edits.js";
import { reloadDefinition } from "./reload.js";
import { borrowedSchema, mutation, query, type Controller } from "../../app/controller.js";

const definitionDocument = borrowedSchema<Record<string, unknown>>();

const definitionResult = z.object({ definition: definitionDocument });

const agentIdInput = z.object({ agentId: z.string() });

async function clearDefaultAgent(app: App, agentId: string): Promise<void> {
  if (app.settings.defaultAgent === agentId) await app.settings.reset("defaultAgent");
  for (const workspace of app.workspaces.list()) {
    const scope = await app.settings.forCwd(workspace.cwd);
    if (scope.defaultAgent === agentId) await scope.reset("defaultAgent");
  }
}

async function written(app: App, pending: PendingDefinition): Promise<Record<string, unknown>> {
  return await app.definitions.write(pending.id, pending.document);
}

async function rewritten(
  app: App,
  pending: PendingDefinition,
  before: Record<string, unknown> | undefined,
): Promise<Record<string, unknown>> {
  const document = await written(app, pending);
  if (before === undefined || JSON.stringify(document) !== JSON.stringify(before)) {
    await reloadDefinition(app, pending.id);
  }
  return document;
}

export const definitionController = {
  "config.agents.list": query(z.void(), z.array(definitionDocument), (_input, { app }) =>
    app.definitions.documents(),
  ),
  "config.agents.get": query(agentIdInput, definitionResult, ({ agentId }, { app }) => ({
    definition: definitionOrThrow(app, agentId),
  })),
  "config.agents.create": mutation(
    z.object({ definition: definitionDocument }),
    definitionResult,
    async ({ definition }, { app }) => ({
      definition: await rewritten(app, definitionToAdd(app, definition), undefined),
    }),
  ),
  "config.agents.update": mutation(
    z.object({ agentId: z.string(), change: borrowedSchema<Record<string, unknown>>() }),
    definitionResult,
    async ({ agentId, change }, { app }) => {
      const before = definitionOrThrow(app, agentId);
      return { definition: await rewritten(app, definitionToUpdate(app, agentId, change), before) };
    },
  ),
  "config.agents.delete": mutation(
    agentIdInput,
    z.object({ agentId: z.string() }),
    async ({ agentId }, { app }) => {
      definitionOrThrow(app, agentId);
      await app.definitions.write(agentId, undefined);
      await clearDefaultAgent(app, agentId);
      return { agentId };
    },
  ),
  "config.agents.reset": mutation(agentIdInput, definitionResult, async ({ agentId }, { app }) => {
    const pending = definitionToReset(app, agentId);

    const before = app.definitions.document(agentId);
    return { definition: await rewritten(app, pending, before) };
  }),
} as const satisfies Controller;
