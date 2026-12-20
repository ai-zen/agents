import { z } from "zod";

import type { App } from "../app/App.js";
import { HostError } from "../link/hostError.js";
import { procedure, type HandlersOf } from "../link/Procedures.js";

import type { AcpExit } from "./AcpExit.js";
import type { Remote } from "./Remote.js";

export const acpProcedures = {

  "acp.attach": procedure({
    kind: "subscription",
    input: z.object({ connectionId: z.string().min(1) }),
    output: z.object({ frame: z.string() }),
  }),

  "acp.frame": procedure({
    kind: "mutation",
    input: z.object({ connectionId: z.string().min(1), frame: z.string() }),
    output: z.object({}),
  }),
} as const;

export function acpHandlers(app: App): HandlersOf<typeof acpProcedures> {
  return {
    "acp.attach": ({ connectionId }, ctx) => {
      const remote = acpOf(app).openRemote(connectionId);

      ctx.signal?.addEventListener(
        "abort",
        () => {
          void remote.close();
        },
        { once: true },
      );
      return framesOf(remote);
    },
    "acp.frame": ({ connectionId, frame }) => {
      acpOf(app).deliverRemote(connectionId, frame);
      return {};
    },
  };
}

async function* framesOf(remote: Remote): AsyncIterable<{ frame: string }> {
  for await (const frame of remote.frames()) yield { frame };
}

function acpOf(app: App): AcpExit {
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
