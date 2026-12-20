import { z } from "zod";

import { procedure, type HandlersOf } from "../../link/Procedures.js";
import type { App } from "../../app/App.js";
import { noticeRowSchema } from "./records.js";

export const noticeProcedures = {
  "notice.list": procedure({
    kind: "query",
    input: z.object({ sessionId: z.string().optional() }),
    output: z.object({ notices: z.array(noticeRowSchema) }),
  }),
  "notice.clear": procedure({
    kind: "mutation",
    input: z.object({ sessionId: z.string().optional() }),
    output: z.object({}),
  }),

  "notice.delete": procedure({
    kind: "mutation",
    input: z.object({ id: z.string() }),
    output: z.object({ changed: z.boolean() }),
  }),
} as const;

export function noticeHandlers(app: App): HandlersOf<typeof noticeProcedures> {
  return {

    "notice.list": ({ sessionId }) => ({
      notices: sessionId === undefined ? app.notices.list() : app.notices.list(sessionId),
    }),

    "notice.clear": ({ sessionId }) => {
      app.notices.clear(sessionId);
      return {};
    },

    "notice.delete": ({ id }) => ({ changed: app.notices.clearOne(id) !== undefined }),
  };
}
