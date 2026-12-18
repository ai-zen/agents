/**
 * ACP 那道口子的两条过程：`acp.attach`（订阅，下行）与 `acp.frame`（改，上行）。
 *
 * 为什么是两条而不是一条：一把 ACP 连接两头都在说话，而本仓的订阅只有一头 —— 挂上之后对端再也塞不进
 * 东西。于是下行的帧（这台 App → 编辑器）走订阅那一条，上行的帧（编辑器 → 这台 App）走改那一条，
 * 两条凭同一串 `connectionId` 认作同一条连接（那串 id 由连上来的那一侧挑）。
 *
 * 帧就是**一行 NDJSON 的正文，不含结尾那个换行**：这一层不解析它，也不把 ACP 的方法折成过程表上的别的
 * 名字 —— 认方法与参数是 `agent.ts` 那一层的事，这里送过去的是什么它还看见什么。
 *
 * 实现在 `app.acp` 那一个服务上（`AcpExit.ts` 的 `openRemote` / `deliverRemote`），根上没有那一颗
 * 就是 `unsupported` / `acp-missing`：这道口子是 ACP 出口开的，没装它就没有。
 */
import { z } from "zod";

import type { App } from "../app/App.js";
import { HostError } from "../link/hostError.js";
import { procedure, type HandlersOf } from "../link/Procedures.js";

import type { AcpExit } from "./AcpExit.js";
import type { Remote } from "./Remote.js";

export const acpProcedures = {
  /** 挂一道口子，把这一条连接上要发给编辑器的帧一片一片交出去（订阅收场 → 这条连接拆掉） */
  "acp.attach": procedure({
    kind: "subscription",
    input: z.object({ connectionId: z.string().min(1) }),
    output: z.object({ frame: z.string() }),
  }),
  /** 编辑器来的一帧喂进同一条连接；那一帧没人接（认不出这个 id）是 `not-found` */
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
      // 订阅断了（编辑器关了、或者连它那一个进程没了）就把这一条拆掉：不拆的话那条 ACP 连接还挂在这台
      // App 上，没人再取它的帧，而 `App.stop()` 要等它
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

/** 订阅那一头要的那一串：一条连接上的帧，一帧一片；这一条连接收场就完 */
async function* framesOf(remote: Remote): AsyncIterable<{ frame: string }> {
  for await (const frame of remote.frames()) yield { frame };
}

/** 根上那一格 ACP 出口；这一颗没装就没有这道口子 */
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
