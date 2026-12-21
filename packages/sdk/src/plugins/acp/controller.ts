import { z } from "zod";

import { serviceOf } from "../../app/App.js";
import { hostProcedure, hostStream, type HostRoutes } from "../trpc/t.js";

const connectionInput = z.object({ connectionId: z.string().min(1) });

export const acpRoutes = {
  "acp.attach": hostStream(z.object({ frame: z.string() }))
    .input(connectionInput)
    .subscription(({ input, ctx }) =>
      serviceOf(ctx.app, "acp").remoteFrames(input.connectionId, ctx.signal),
    ),
  "acp.frame": hostProcedure
    .input(z.object({ connectionId: z.string().min(1), frame: z.string() }))
    .output(z.object({}))
    .mutation(({ input, ctx }) => {
      serviceOf(ctx.app, "acp").deliverRemote(input.connectionId, input.frame);
      return {};
    }),
} as const satisfies HostRoutes;
