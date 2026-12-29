import { z } from "zod";

export const asyncTaskSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("exec"),
    task_id: z.string(),
    command: z.string(),
  }),
  z.object({
    kind: z.literal("timeout"),
    task_id: z.string(),
    ms: z.number(),
    label: z.string().optional(),
  }),
]);

export type AsyncTaskRow = z.infer<typeof asyncTaskSchema>;
