import { z } from "zod";

import { procedure, type HandlersOf } from "../../link/Procedures.js";
import type { App } from "../../app/App.js";
import { sessionWireRowOf, sessionWireRowSchema } from "../session/records.js";
import { searchHitSchema } from "./records.js";

export const searchProcedures = {
  "search.messages": procedure({
    kind: "query",
    input: z.object({
      keyword: z.string(),
      scope: z
        .union([z.object({ sessionId: z.string() }), z.object({ workspaceId: z.string() })])
        .optional(),
      limit: z.number().int().positive(),
    }),
    output: z.array(searchHitSchema),
  }),

  "search.sessions": procedure({
    kind: "query",
    input: z.object({
      keyword: z.string(),
      workspaceId: z.string().optional(),
      limit: z.number().int().positive(),
    }),
    output: z.array(sessionWireRowSchema),
  }),
} as const;

export function searchHandlers(app: App): HandlersOf<typeof searchProcedures> {
  return {

    "search.messages": ({ keyword, scope, limit }) =>
      app.search.messages(keyword, { scope, limit }),

    "search.sessions": ({ keyword, workspaceId, limit }) =>
      app.search
        .sessions(keyword, { workspaceId, limit })
        .map((row) => sessionWireRowOf(app.rows.claims("session"), row)),
  };
}
