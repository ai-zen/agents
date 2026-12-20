import { z } from "zod";

import { noticeRowSchema } from "./records.js";
import { mutation, query, type Controller } from "../../app/controller.js";

export const noticeController = {
  "notice.list": query(
    z.object({ sessionId: z.string().optional() }),
    z.object({ notices: z.array(noticeRowSchema) }),
    ({ sessionId }, { app }) => ({
      notices: sessionId === undefined ? app.notices.list() : app.notices.list(sessionId),
    }),
  ),
  "notice.clear": mutation(
    z.object({ sessionId: z.string().optional() }),
    z.object({}),
    ({ sessionId }, { app }) => {
      app.notices.clear(sessionId);
      return {};
    },
  ),
  "notice.delete": mutation(
    z.object({ id: z.string() }),
    z.object({ changed: z.boolean() }),
    ({ id }, { app }) => ({ changed: app.notices.clearOne(id) !== undefined }),
  ),
} as const satisfies Controller;
