import type { AgentNS } from "@ai-zen/agents-core";
import { z } from "zod";

import { borrowedSchema } from "../trpc/schema.js";

export type MessageSearchScope =
  { session_id: string } | { session_ids: readonly string[] } | { workspace_id: string } | undefined;

export const searchHitSchema = z.object({
  message_id: z.string(),
  session_id: z.string(),
  session_name: z.string(),
  snippet: z.string(),
  message: borrowedSchema<AgentNS.Message>(),
});

export type SearchHit = z.infer<typeof searchHitSchema>;
