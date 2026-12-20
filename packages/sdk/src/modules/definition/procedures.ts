import { z } from "zod";

import { borrowedSchema, procedure, type HandlersOf } from "../../link/Procedures.js";
import type { App } from "../../app/App.js";
import {
  definitionOrThrow,
  definitionToAdd,
  definitionToReset,
  definitionToUpdate,
  type PendingDefinition,
} from "./edits.js";
import { reloadDefinition } from "./reload.js";

const definitionDocument = borrowedSchema<Record<string, unknown>>();

const definitionResult = z.object({ definition: definitionDocument });

const agentIdInput = z.object({ agentId: z.string() });

export const definitionProcedures = {

  "config.agents.list": procedure({
    kind: "query",
    input: z.void(),
    output: z.array(definitionDocument),
  }),

  "config.agents.get": procedure({
    kind: "query",
    input: agentIdInput,
    output: definitionResult,
  }),

  "config.agents.create": procedure({
    kind: "mutation",
    input: z.object({ definition: definitionDocument }),
    output: definitionResult,
  }),

  "config.agents.update": procedure({
    kind: "mutation",
    input: z.object({ agentId: z.string(), change: borrowedSchema<Record<string, unknown>>() }),
    output: definitionResult,
  }),

  "config.agents.delete": procedure({
    kind: "mutation",
    input: agentIdInput,
    output: z.object({ agentId: z.string() }),
  }),

  "config.agents.reset": procedure({
    kind: "mutation",
    input: agentIdInput,
    output: definitionResult,
  }),
} as const;

export function definitionHandlers(app: App): HandlersOf<typeof definitionProcedures> {
  return {
    "config.agents.list": () => app.definitions.documents(),

    "config.agents.get": ({ agentId }) => ({ definition: definitionOrThrow(app, agentId) }),

    "config.agents.create": async ({ definition }) => ({

      definition: await rewritten(app, definitionToAdd(app, definition), undefined),
    }),

    "config.agents.update": async ({ agentId, change }) => {
      const before = definitionOrThrow(app, agentId);
      return { definition: await rewritten(app, definitionToUpdate(app, agentId, change), before) };
    },

    "config.agents.delete": async ({ agentId }) => {

      definitionOrThrow(app, agentId);
      await app.definitions.write(agentId, undefined);
      await clearDefaultAgent(app, agentId);
      return { agentId };
    },

    "config.agents.reset": async ({ agentId }) => {
      const pending = definitionToReset(app, agentId);

      const before = app.definitions.document(agentId);
      return { definition: await rewritten(app, pending, before) };
    },
  };
}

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
