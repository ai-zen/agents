import { z } from "zod";

import { hostProcedure, hostStream, type HostRoutes } from "../trpc/t.js";
import { AcpServe } from "./AcpServe.js";

const connectionInput = z.object({ connectionId: z.string().min(1) });

export const acpRoutes = {
  "acp.attach": hostStream(z.object({ frame: z.string() }))
    .input(connectionInput)
    .subscription(({ input, ctx }) =>
      AcpServe.of(ctx.app).remoteFrames(input.connectionId, ctx.signal),
    ),
  "acp.frame": hostProcedure
    .input(z.object({ connectionId: z.string().min(1), frame: z.string() }))
    .output(z.object({}))
    .mutation(({ input, ctx }) => {
      AcpServe.of(ctx.app).deliverRemote(input.connectionId, input.frame);
      return {};
    }),
} as const satisfies HostRoutes;
