import { z } from "zod";

import { serviceOf } from "../../../app/App.js";
import { searchHitSchema } from "../../../modules/search/records.js";
import { sessionWireRowSchema } from "../../../modules/session/records.js";
import { hostProcedure, type HostRoutes } from "../t.js";

export const searchRoutes = {
  "search.messages": hostProcedure
    .input(
      z.object({
        keyword: z.string(),
        within: z
          .union([z.object({ sessionId: z.string() }), z.object({ workspaceId: z.string() })])
          .optional(),
        limit: z.number().int().positive(),
      }),
    )
    .output(z.object({ messages: z.array(searchHitSchema) }))
    .query(({ input, ctx }) => ({
      messages: serviceOf(ctx.app, "search").messages(input.keyword, {
        within: input.within,
        limit: input.limit,
      }),
    })),
  "search.sessions": hostProcedure
    .input(
      z.object({
        keyword: z.string(),
        workspaceId: z.string().optional(),
        limit: z.number().int().positive(),
      }),
    )
    .output(z.object({ sessions: z.array(sessionWireRowSchema) }))
    .query(({ input, ctx }) => ({
      sessions: serviceOf(ctx.app, "search")
        .sessions(input.keyword, { workspaceId: input.workspaceId, limit: input.limit })
        .map((row) => ctx.app.sessions.wireRowOf(row)),
    })),
} as const satisfies HostRoutes;
