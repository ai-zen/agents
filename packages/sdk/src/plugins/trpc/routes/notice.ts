import { z } from "zod";

import { noticeRowSchema } from "../../../modules/notice/records.js";
import { hostProcedure, type HostRoutes } from "../t.js";

export const noticeRoutes = {
  "notice.list": hostProcedure
    .input(z.object({ sessionId: z.string().optional() }))
    .output(z.object({ notices: z.array(noticeRowSchema) }))
    .query(({ input, ctx }) => ({ notices: ctx.app.notices.list(input.sessionId) })),
  "notice.clear": hostProcedure
    .input(z.object({ sessionId: z.string().optional() }))
    .output(z.object({}))
    .mutation(({ input, ctx }) => {
      ctx.app.notices.clear(input.sessionId);
      return {};
    }),
  "notice.delete": hostProcedure
    .input(z.object({ id: z.string() }))
    .output(z.object({ changed: z.boolean() }))
    .mutation(({ input, ctx }) => ({ changed: ctx.app.notices.clearOne(input.id) !== undefined })),
} as const satisfies HostRoutes;
