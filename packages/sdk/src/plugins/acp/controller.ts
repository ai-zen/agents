import { z } from "zod";

import { HostError } from "../../app/errors.js";
import { hostProcedure, hostStream, type HostRoutes } from "../trpc/t.js";

const connectionInput = z.object({ connectionId: z.string().min(1) });

export const acpRoutes = {
  "acp.attach": hostStream(z.object({ frame: z.string() }))
    .input(connectionInput)
    .subscription(({ input, ctx }) => {
      const acp = ctx.app.acp;
      if (acp === undefined) {
        throw new HostError(
          "unsupported",
          "acp-missing",
          "该 App 上没有 ACP 服务（app.acp）：需安装 acpServe() 插件后才能使用 ACP",
        );
      }
      return acp.remoteFrames(input.connectionId, ctx.signal);
    }),
  "acp.frame": hostProcedure
    .input(z.object({ connectionId: z.string().min(1), frame: z.string() }))
    .output(z.object({}))
    .mutation(({ input, ctx }) => {
      const acp = ctx.app.acp;
      if (acp === undefined) {
        throw new HostError(
          "unsupported",
          "acp-missing",
          "该 App 上没有 ACP 服务（app.acp）：需安装 acpServe() 插件后才能使用 ACP",
        );
      }
      acp.deliverRemote(input.connectionId, input.frame);
      return {};
    }),
} as const satisfies HostRoutes;
