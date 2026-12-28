import { z } from "zod";

import { hostProcedure, hostStream, type HostRoutes } from "../trpc/t.js";

const connectionInput = z.object({ connection_id: z.string().min(1) });

export const acpRoutes = {
  "acp.attach": hostStream(z.object({ frame: z.string() }))
    .input(connectionInput)
    .subscription(({ input, ctx }) => ctx.app.acp.remoteFrames(input.connection_id, ctx.signal)),
  "acp.frame": hostProcedure
    .input(z.object({ connection_id: z.string().min(1), frame: z.string() }))
    .output(z.object({}))
    .mutation(({ input, ctx }) => {
      ctx.app.acp.deliverRemote(input.connection_id, input.frame);
      return {};
    }),
} as const satisfies HostRoutes;
