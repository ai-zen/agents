import { z } from "zod";

import { dimensionSchema } from "../../agents/Permissions.js";
import { TrpcServe } from "../TrpcServe.js";
import { hostRoutesOf, routeNames } from "../router.js";
import { hostProcedure, type HostRoutes } from "../t.js";

const rejectionSchema = z.union([
  z.object({ name: z.string(), why: z.literal("missing-domain"), domain: z.string() }),
  z.object({ name: z.string(), why: z.literal("image-models-missing") }),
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

export const hostRoutes = {
  "host.initialize": hostProcedure
    .input(z.void())
    .output(
      z.object({
        protocolVersion: z.literal(1),
        procedures: z.array(z.string()),
        modules: z.array(z.string()),
        versions: z.object({ host: z.string(), sdk: z.string(), core: z.string() }),
        launcher: z.boolean().optional(),
      }),
    )
    .query(({ ctx }) => ({
      protocolVersion: 1 as const,

      procedures: routeNames(hostRoutesOf(ctx.app)),
      modules: ctx.app.serviceNames,
      versions: ctx.app.versions,
      launcher: ctx.app.launcher,
    })),
  "host.diagnostics": hostProcedure
    .input(z.object({ session_id: z.string().min(1) }))
    .output(z.object({ report: z.array(rejectionSchema) }))
    .query(async ({ input, ctx }) => ({
      report: [...(await ctx.app.sessions.diagnostics(input.session_id))],
    })),
  "host.shutdown": hostProcedure
    .input(z.void())
    .output(z.object({ accepted: z.literal(true) }))
    .mutation(({ ctx }) => {
      TrpcServe.requestShutdown(ctx.app);
      return { accepted: true as const };
    }),
} as const satisfies HostRoutes;
