import { z } from "zod";

import { mutation, subscription, type Controller } from "../app/controller.js";
import { HostError } from "../app/errors.js";
import type { AcpExit } from "./AcpExit.js";
import type { Remote } from "./Remote.js";

export const acpController = {
  "acp.attach": subscription(
    z.object({ connectionId: z.string().min(1) }),
    z.object({ frame: z.string() }),
    ({ connectionId }, ctx) => {
      const remote = acpOf(ctx.app).openRemote(connectionId);
      ctx.signal?.addEventListener(
        "abort",
        () => {
          void remote.close();
        },
        { once: true },
      );
      return framesOf(remote);
    },
  ),
  "acp.frame": mutation(
    z.object({ connectionId: z.string().min(1), frame: z.string() }),
    z.object({}),
    ({ connectionId, frame }, { app }) => {
      acpOf(app).deliverRemote(connectionId, frame);
      return {};
    },
  ),
} as const satisfies Controller;

async function* framesOf(remote: Remote): AsyncIterable<{ frame: string }> {
  for await (const frame of remote.frames()) yield { frame };
}

function acpOf(app: import("../app/App.js").App): AcpExit {
  const exit = app.module<AcpExit>("acp");
  if (exit === undefined) {
    throw new HostError(
      "unsupported",
      "acp-missing",
      "这台 App 上没有 ACP 出口（app.acp）：装一颗 acpExit() 才有这道口子",
    );
  }
  return exit;
}
