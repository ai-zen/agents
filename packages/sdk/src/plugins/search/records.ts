import type { AgentNS } from "@ai-zen/agents-core";
import { z } from "zod";

import { borrowedSchema } from "../trpc/schema.js";

export type MessageSearchScope =
  { sessionId: string } | { sessionIds: readonly string[] } | { workspaceId: string } | undefined;

export const searchHitSchema = z.object({
  messageId: z.string(),
  sessionId: z.string(),
  sessionName: z.string(),
  snippet: z.string(),
  message: borrowedSchema<AgentNS.Message>(),
});

export type SearchHit = z.infer<typeof searchHitSchema>;
