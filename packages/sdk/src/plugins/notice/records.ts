import { z } from "zod";

export const noticeRowSchema = z.object({
  id: z.string(),

  level: z.enum(["info", "success", "warning", "error"]),

  code: z.string(),

  sessionId: z.string().nullable().optional(),
  message: z.string(),
  durationMs: z.number().nullable(),
  createdAt: z.number(),
});

export type NoticeRow = z.infer<typeof noticeRowSchema>;

export type NoticeLevel = NoticeRow["level"];
