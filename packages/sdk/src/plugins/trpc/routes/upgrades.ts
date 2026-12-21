import { z } from "zod";

import { hostProcedure, type HostRoutes } from "../t.js";

export const upgradesRoutes = {
  "host.upgrade": hostProcedure
    .input(z.object({ version: z.string().min(1) }))
    .output(z.object({ version: z.string(), restarting: z.literal(true) }))
    .mutation(({ input, ctx }) => {
      const upgrades = ctx.app.upgrades;
      if (upgrades === undefined) throw new Error("upgrades 插件未安装：无法获取其服务");
      return upgrades.upgrade(input.version);
    }),
} as const satisfies HostRoutes;
