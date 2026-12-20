import type { AgentNS } from "@ai-zen/agents-core";
import { z } from "zod";

import { runOneShot } from "../../../modules/session/oneShot.js";
import { borrowedSchema } from "../schema.js";
import { hostProcedure, type HostRoutes } from "../t.js";

export const oneShotRoutes = {
  "runtime.agent.runOnce": hostProcedure
    .input(
      z.object({
        cwd: z.string().min(1),
        agentId: z.string().min(1),
        content: z.union([z.string(), z.array(borrowedSchema<AgentNS.MessageContentSection>())]),
        messageId: z.string().optional(),
      }),
    )
    .output(z.object({ messages: z.array(borrowedSchema<AgentNS.Message>()) }))
    .mutation(({ input, ctx }) =>
      runOneShot(ctx.app, {
        ...input,
        ...(ctx.signal === undefined ? {} : { signal: ctx.signal }),
      }),
    ),
} as const satisfies HostRoutes;
