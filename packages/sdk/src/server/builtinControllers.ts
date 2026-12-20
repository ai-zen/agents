import { z } from "zod";

import { mutation, query, type Controller } from "../app/controller.js";
import { acpController } from "../acp/controller.js";
import { assetController } from "../modules/asset/controller.js";
import { definitionController } from "../modules/definition/controller.js";
import { dimensionSchema } from "../modules/definition/Permissions.js";
import { formController } from "../modules/form/controller.js";
import { noticeController } from "../modules/notice/controller.js";
import { modelsController } from "../modules/models/controller.js";
import { searchController } from "../modules/search/controller.js";
import { sessionController } from "../modules/session/controller.js";
import { oneShotController } from "../modules/session/oneShot.js";
import { settingsController } from "../modules/settings/controller.js";
import { workspaceController } from "../modules/workspace/controller.js";
import { pluginsController } from "../plugin/controller.js";
import { HostError } from "../app/errors.js";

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

function procedureNames(app: import("../app/App.js").App): string[] {
  return [
    ...builtinControllerNames,
    ...app.controllers.list().flatMap((controller) => Object.keys(controller)),
  ];
}

export const hostController = {
  "host.initialize": query(
    z.void(),
    z.object({
      protocolVersion: z.literal(1),
      procedures: z.array(z.string()),
      modules: z.array(z.string()),
      versions: z.object({ host: z.string(), sdk: z.string(), core: z.string() }),
      version: z.string(),
      deps: z.object({ core: z.string(), sdk: z.string() }),
      launcher: z.boolean().optional(),
    }),
    (_input, { app }) => ({
      protocolVersion: 1 as const,
      procedures: procedureNames(app),
      modules: app.modules.names(),
      versions: app.versions,
      version: app.versions.host,
      deps: { core: app.versions.core, sdk: app.versions.sdk },
      launcher: app.launcher,
    }),
  ),
  "host.diagnostics": query(
    z.object({ sessionId: z.string().min(1) }),
    z.object({ report: z.array(rejectionSchema) }),
    async ({ sessionId }, { app }) => ({
      report: [...(await app.sessions.diagnostics(sessionId))],
    }),
  ),
  "host.shutdown": mutation(
    z.void(),
    z.object({ accepted: z.literal(true) }),
    (_input, { app }) => {
      const trpc = app.module<{ requestShutdown?: () => void }>("trpc");
      if (typeof trpc?.requestShutdown !== "function") {
        throw new HostError(
          "unsupported",
          "lifecycle-missing",
          `这台宿主跑不了「host.shutdown」：它起动时没有接生命周期端口，这里没有谁能停掉或者升级这个进程`,
          { procedure: "host.shutdown" },
        );
      }
      trpc.requestShutdown();
      return { accepted: true as const };
    },
  ),
} as const satisfies Controller;

export const builtinControllers = [
  modelsController,
  settingsController,
  definitionController,
  workspaceController,
  sessionController,
  oneShotController,
  noticeController,
  assetController,
  searchController,
  formController,
  pluginsController,
  hostController,
  acpController,
] as const;

export const builtinControllerNames: ReadonlySet<string> = new Set(
  builtinControllers.flatMap((controller) => Object.keys(controller)),
);
