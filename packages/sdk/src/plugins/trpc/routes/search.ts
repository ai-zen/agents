import { z } from "zod";

import { searchHitSchema } from "../../search/records.js";
import { sessionWireRowSchema } from "../../session/records.js";
import { hostProcedure, type HostRoutes } from "../t.js";

export const searchRoutes = {
  "search.messages": hostProcedure
    .input(
      z.object({
        keyword: z.string(),
        within: z
          .union([z.object({ session_id: z.string() }), z.object({ workspace_id: z.string() })])
          .optional(),
        limit: z.number().int().positive(),
      }),
    )
    .output(z.object({ messages: z.array(searchHitSchema) }))
    .query(async ({ input, ctx }) => ({
      messages: await ctx.app.search.messages(input.keyword, {
        within: input.within,
        limit: input.limit,
      }),
    })),
  "search.sessions": hostProcedure
    .input(
      z.object({
        keyword: z.string(),
        workspace_id: z.string().optional(),
        limit: z.number().int().positive(),
      }),
    )
    .output(z.object({ sessions: z.array(sessionWireRowSchema) }))
    .query(async ({ input, ctx }) => ({
      sessions: (
        await ctx.app.search.sessions(input.keyword, {
          workspace_id: input.workspace_id,
          limit: input.limit,
        })
      ).map((row) => ctx.app.sessions.wireRowOf(row)),
    })),
} as const satisfies HostRoutes;
