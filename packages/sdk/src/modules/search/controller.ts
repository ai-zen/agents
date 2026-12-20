import { z } from "zod";

import { sessionWireRowOf, sessionWireRowSchema } from "../session/records.js";
import { searchHitSchema } from "./records.js";
import { query, type Controller } from "../../app/controller.js";

export const searchController = {
  "search.messages": query(
    z.object({
      keyword: z.string(),
      scope: z
        .union([z.object({ sessionId: z.string() }), z.object({ workspaceId: z.string() })])
        .optional(),
      limit: z.number().int().positive(),
    }),
    z.array(searchHitSchema),
    ({ keyword, scope, limit }, { app }) => app.search.messages(keyword, { scope, limit }),
  ),
  "search.sessions": query(
    z.object({
      keyword: z.string(),
      workspaceId: z.string().optional(),
      limit: z.number().int().positive(),
    }),
    z.array(sessionWireRowSchema),
    ({ keyword, workspaceId, limit }, { app }) =>
      app.search
        .sessions(keyword, { workspaceId, limit })
        .map((row) => sessionWireRowOf(app.rows.claims("session"), row)),
  ),
} as const satisfies Controller;
