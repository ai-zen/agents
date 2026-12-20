import { TRPC_ERROR_CODES_BY_KEY, getErrorShape } from "@trpc/server/unstable-core-do-not-import";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import type { Procedure, ProcedureTable } from "../link/Procedures.js";
import { procedure } from "../link/Procedures.js";
import { HostError } from "../link/hostError.js";
import { systemClock } from "../app/ports.js";
import { Credentials } from "../modules/credential/Credentials.js";
import { MemoryStore } from "../store/MemoryStore.js";
import { createHostApiRouter, type ConnectionContext, type Handler } from "./trpc.js";

type Router = ReturnType<typeof createHostApiRouter>;

const credentials = new Credentials({ store: new MemoryStore(), clock: systemClock });
const context: ConnectionContext = {
  app: { credentials } as unknown as ConnectionContext["app"],
  token: credentials.create("test").token,
};

const history: Procedure = procedure({
  kind: "query",
  input: z.object({ sessionId: z.string() }),
  output: z.object({}),
});

async function failureOf(router: Router, name: string, input: unknown): Promise<unknown> {
  const caller = router.createCaller(context) as unknown as Record<
    string,
    (input: unknown) => Promise<unknown>
  >;
  return caller[name](input).then(
    () => undefined,
    (cause: unknown) => cause,
  );
}

function frameOf(router: Router, error: unknown, path: string, input: unknown) {
  return getErrorShape({
    config: router._def._config,
    error: error as Parameters<typeof getErrorShape>[0]["error"],
    path,
    type: "query",
    input,
    ctx: context,
  });
}

describe("路由那一层", () => {
  it("表上有名字而实现表没有：当场抛，句子点名漏了哪一个", () => {
    const procedures: ProcedureTable = { "session.history": history, "session.list": history };
    const handlers: Record<string, Handler> = { "session.history": () => ({}) };

    expect(() => createHostApiRouter({ procedures: [procedures], handlers })).toThrow(
      "过程表上有名字没有对应的实现：session.list",
    );
  });

  it("过程抛 HostError：那一帧的六格按分类算，句子是成品句", async () => {
    const router = createHostApiRouter({
      procedures: [{ "session.history": history }],
      handlers: {
        "session.history": () => {
          throw new HostError("not-found", "session-missing", "会话「x」不在");
        },
      },
    });

    const input = { sessionId: "x" };
    const error = await failureOf(router, "session.history", input);
    const frame = frameOf(router, error, "session.history", input);

    expect(frame.code).toBe(TRPC_ERROR_CODES_BY_KEY.NOT_FOUND);
    expect(frame.data.code).toBe("NOT_FOUND");
    expect(frame.data.httpStatus).toBe(404);
    expect(frame.data.hostCode).toBe("session-missing");
    expect(frame.data.hostCategory).toBe("not-found");

    expect("hostDetails" in frame.data).toBe(false);

    expect(frame.message).toBe("会话「x」不在");
  });

  it("叫一个表上没有的名字：落进 not-found / procedure-missing", async () => {
    const router = createHostApiRouter({
      procedures: [{ "session.history": history }],
      handlers: { "session.history": () => ({}) },
    });

    const error = await failureOf(router, "session.nope", {});
    const frame = frameOf(router, error, "session.nope", {});

    expect(frame.data.hostCode).toBe("procedure-missing");
    expect(frame.data.hostCategory).toBe("not-found");
  });
});
