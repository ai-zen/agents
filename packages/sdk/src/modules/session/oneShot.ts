import { resolve } from "node:path";

import { Agent, type AgentNS, type AgentHooks } from "@ai-zen/agents-core";
import { z } from "zod";

import { borrowedSchema, procedure, type HandlersOf } from "../../link/Procedures.js";
import type { App } from "../../app/App.js";
import { assetTransportHooks } from "../asset/transport.js";
import type { AgentDefinitionRead } from "../definition/Definitions.js";
import { resolveModel } from "../models/resolveModel.js";
import { describe } from "../../app/document.js";
import { hardLineOf } from "../../plugins/guard/hardLine.js";
import { HostError } from "../../link/hostError.js";
import { assemble } from "../workspace/Assembly.js";

export const oneShotProcedures = {
  "runtime.agent.runOnce": procedure({
    kind: "mutation",
    input: z.object({
      cwd: z.string().min(1),
      agentId: z.string().min(1),
      content: z.union([z.string(), z.array(borrowedSchema<AgentNS.MessageContentSection>())]),
      messageId: z.string().optional(),
    }),

    output: z.object({ messages: z.array(borrowedSchema<AgentNS.Message>()) }),
  }),
} as const;

export interface OneShotRequest {
  readonly cwd: string;
  readonly agentId: string;
  readonly content: AgentNS.MessageContent;
  readonly messageId?: string;

  readonly signal?: AbortSignal;
}

export function oneShotHandlers(app: App): HandlersOf<typeof oneShotProcedures> {
  return {

    "runtime.agent.runOnce": async (input, ctx) =>
      runOneShot(app, { ...input, ...(ctx.signal === undefined ? {} : { signal: ctx.signal }) }),
  } satisfies HandlersOf<typeof oneShotProcedures>;
}

export async function runOneShot(
  app: App,
  request: OneShotRequest,
): Promise<{ messages: AgentNS.Message[] }> {

  const cwd = resolve(request.cwd);

  const read = readOrThrow(request.agentId, await app.definitions.refresh(request.agentId));
  const definition = read.definition;

  const settings = await app.settings.forCwd(cwd);
  const resolved = resolveModel(app, { agentId: request.agentId, settings });

  await discoverSources(app, cwd);
  const assembly = assemble(app, {
    cwd,
    model: resolved.model.declaration,

    permissions: definition.permissions,
    shape: "one-shot",
  });

  const strategies = settings.interruptStrategies();
  const agent = new Agent({
    model: resolved.model,
    params: resolved.params,

    messages: read.messages,

    tools: [...assembly.tools],
    lifetime: "one-shot",

    cwd,

    abortedMessageStrategy: strategies.message,
    abortedToolRoundStrategy: strategies.toolRound,
    abortedToolRoundReason: strategies.toolRoundReason,
  });

  const guardLine = definition.guardThreshold;
  if (guardLine !== undefined) {

    agent.use(hardLineOf(guardLine, app.translator.at({ cwd })));
  }
  agent.use(assetTransportHooks(app));

  const messages = await agent.runOnce(
    {
      content: request.content,

      priority: "high",
      source: { kind: "user" },
      ...(request.messageId === undefined ? {} : { messageId: request.messageId }),
    },
    request.signal === undefined ? undefined : { signal: request.signal },
  );

  return { messages };
}

function readOrThrow(agentId: string, read: AgentDefinitionRead | undefined): AgentDefinitionRead {
  if (read === undefined) {
    throw new HostError(
      "not-found",
      "agent-missing",
      `一次性会话跑不起来：这份数据根上没有 id 为「${agentId}」的助手定义`,
      { entity: "agent", agentId },
    );
  }
  return read;
}

async function discoverSources(app: App, cwd: string): Promise<void> {
  for (const source of app.sources.list()) {
    try {
      await source.discover(cwd);
    } catch (cause) {
      app.log.warn(`Source "${source.id}" failed to discover "${cwd}": ${describe(cause)}; skipped`);
    }
  }
}
