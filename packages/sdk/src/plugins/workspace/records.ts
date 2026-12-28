import { z } from "zod";

export const workspaceRowSchema = z.object({
  id: z.string(),

  cwd: z.string(),

  name: z.string(),
  created_at: z.number(),
});

export type WorkspaceRow = z.infer<typeof workspaceRowSchema>;
