import { z } from "zod";

export const asyncTaskSchema = z.object({
  task_id: z.string(),
  command: z.string(),
});

export type AsyncTaskRow = z.infer<typeof asyncTaskSchema>;
