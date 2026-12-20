import { z } from "zod";

import { Upgrades } from "../../upgrades/Upgrades.js";
import { hostProcedure, type HostRoutes } from "../t.js";

export const upgradesRoutes = {
  "host.upgrade": hostProcedure
    .input(z.object({ version: z.string().min(1) }))
    .output(z.object({ version: z.string(), restarting: z.literal(true) }))
    .mutation(({ input, ctx }) => Upgrades.of(ctx.app).upgrade(input.version)),
} as const satisfies HostRoutes;
