import { z } from "zod";

import type { App } from "../app/App.js";
import { acpHandlers, acpProcedures } from "../acp/procedures.js";
import { assetHandlers, assetProcedures } from "../modules/asset/procedures.js";
import { definitionHandlers, definitionProcedures } from "../modules/definition/procedures.js";
import { dimensionSchema } from "../modules/definition/Permissions.js";
import { formHandlers, formProcedures } from "../modules/form/procedures.js";
import { noticeHandlers, noticeProcedures } from "../modules/notice/procedures.js";
import { modelsHandlers, modelsProcedures } from "../modules/models/procedures.js";
import { pluginsHandlers, pluginsProcedures } from "../plugin/procedures.js";
import { searchHandlers, searchProcedures } from "../modules/search/procedures.js";
import { settingsHandlers, settingsProcedures } from "../modules/settings/procedures.js";
import { oneShotHandlers, oneShotProcedures } from "../modules/session/oneShot.js";
import { sessionHandlers, sessionProcedures } from "../modules/session/procedures.js";
import { workspaceHandlers, workspaceProcedures } from "../modules/workspace/procedures.js";
import { HostError } from "./hostError.js";
import {
  mergeProcedures,
  procedure,
  type HandlersOf,
  type MergeTables,
  type ProcedureTable,
} from "./Procedures.js";

const rejectionSchema = z.union([
  z.object({ name: z.string(), why: z.literal("missing-domain"), domain: z.string() }),
  z.object({ name: z.string(), why: z.literal("model-input"), needs: z.enum(["image", "file"]) }),
  z.object({
    name: z.string(),
    why: z.enum(["not-allowed", "denied"]),
    dimension: dimensionSchema,
  }),
  z.object({
    name: z.string(),
    why: z.literal("excluded"),
    by: z.enum(["one-shot", "child-session"]),
  }),
]);

export const hostProcedures = {
  "host.initialize": procedure({
    kind: "query",
    input: z.void(),
    output: z.object({
      protocolVersion: z.literal(1),
      procedures: z.array(z.string()),
      modules: z.array(z.string()),
      versions: z.object({ host: z.string(), sdk: z.string(), core: z.string() }),
      version: z.string(),
      deps: z.object({ core: z.string(), sdk: z.string() }),
      launcher: z.boolean().optional(),
    }),
  }),
  "host.diagnostics": procedure({
    kind: "query",
    input: z.object({ sessionId: z.string().min(1) }),
    output: z.object({ report: z.array(rejectionSchema) }),
  }),
  "host.shutdown": procedure({
    kind: "mutation",
    input: z.void(),
    output: z.object({ accepted: z.literal(true) }),
  }),
} as const;

// 过程名从内置表与已登记的表派生，别手抄清单。
function procedureNames(app: App): string[] {
  return Object.keys(mergeBuiltinProcedures(app.routes.list()));
}

function lifecycleMissing(name: string): HostError {
  return new HostError(
    "unsupported",
    "lifecycle-missing",
    `这台宿主跑不了「${name}」：它起动时没有接生命周期端口，这里没有谁能停掉或者升级这个进程`,
    { procedure: name },
  );
}

function hostHandlers(app: App): HandlersOf<typeof hostProcedures> {
  return {
    "host.initialize": () => ({
      protocolVersion: 1,
      procedures: procedureNames(app),
      modules: app.modules.names(),
      versions: app.versions,
      version: app.versions.host,
      deps: { core: app.versions.core, sdk: app.versions.sdk },
      launcher: app.launcher,
    }),

    "host.diagnostics": async ({ sessionId }) => ({
      report: [...(await app.sessions.diagnostics(sessionId))],
    }),

    "host.shutdown": () => {
      throw lifecycleMissing("host.shutdown");
    },
  };
}

export const builtinProcedures = [
  modelsProcedures,
  settingsProcedures,
  definitionProcedures,
  workspaceProcedures,
  sessionProcedures,
  oneShotProcedures,
  noticeProcedures,
  assetProcedures,
  searchProcedures,
  formProcedures,
  pluginsProcedures,
  hostProcedures,
  acpProcedures,
] as const;

export type BuiltinProcedures = MergeTables<typeof builtinProcedures>;

export function isBuiltinProcedure(name: string): boolean {
  return builtinProcedures.some((table) => Object.hasOwn(table, name));
}

export function mergeBuiltinProcedures(routes: readonly ProcedureTable[] = []): ProcedureTable {
  return mergeProcedures([...builtinProcedures, ...routes]);
}

export function builtinHandlers(app: App): HandlersOf<BuiltinProcedures> {
  return {
    ...modelsHandlers(app),
    ...settingsHandlers(app),
    ...definitionHandlers(app),
    ...workspaceHandlers(app),
    ...sessionHandlers(app),
    ...oneShotHandlers(app),
    ...noticeHandlers(app),
    ...assetHandlers(app),
    ...searchHandlers(app),
    ...formHandlers(app),
    ...pluginsHandlers(app),
    ...hostHandlers(app),
    ...acpHandlers(app),
  } satisfies HandlersOf<BuiltinProcedures>;
}
