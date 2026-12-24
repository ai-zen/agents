import { z } from "zod";

import { hostProcedure, type HostRoutes } from "../t.js";

export const upgradesRoutes = {
  "upgrades.upgrade": hostProcedure
    .input(z.object({ version: z.string().min(1) }))
    .output(z.object({ version: z.string(), restarting: z.literal(true) }))
    .mutation(({ input, ctx }) => ctx.app.upgrades.upgrade(input.version)),
} as const satisfies HostRoutes;
