import { z } from "zod";

export const noticeRowSchema = z.object({
  id: z.string(),

  level: z.enum(["info", "success", "warning", "error"]),

  code: z.string(),

  session_id: z.string().nullable().optional(),
  message: z.string(),
  duration_ms: z.number().nullable(),
  created_at: z.number(),
});

export type NoticeRow = z.infer<typeof noticeRowSchema>;

export type NoticeLevel = NoticeRow["level"];
