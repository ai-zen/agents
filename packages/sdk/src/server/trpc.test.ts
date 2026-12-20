import { TRPC_ERROR_CODES_BY_KEY, getErrorShape } from "@trpc/server/unstable-core-do-not-import";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { query } from "../app/controller.js";
import { HostError } from "../app/errors.js";
import { systemClock } from "../app/ports.js";
import { Credentials } from "../modules/credential/Credentials.js";
import { MemoryStore } from "../store/MemoryStore.js";
import { createHostApiRouter, type ConnectionContext } from "./trpc.js";

type Router = ReturnType<typeof createHostApiRouter>;

const credentials = new Credentials({ store: new MemoryStore(), clock: systemClock });
const context: ConnectionContext = {
  app: { credentials } as unknown as ConnectionContext["app"],
  token: credentials.create("test").token,
};

const input = z.object({ sessionId: z.string() });
const output = z.object({});

const history = query(input, output, () => ({}));

const missing = query(input, output, () => {
  throw new HostError("not-found", "session-missing", "会话「x」不在");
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
  it("控制器抛 HostError：那一帧的六格按分类算，句子是成品句", async () => {
    const router = createHostApiRouter({
      controllers: [{ "session.history": missing }],
    });

    const call = { sessionId: "x" };
    const error = await failureOf(router, "session.history", call);
    const frame = frameOf(router, error, "session.history", call);

    expect(frame.code).toBe(TRPC_ERROR_CODES_BY_KEY.NOT_FOUND);
    expect(frame.data.code).toBe("NOT_FOUND");
    expect(frame.data.httpStatus).toBe(404);
    expect(frame.data.hostCode).toBe("session-missing");
    expect(frame.data.hostCategory).toBe("not-found");

    expect("hostDetails" in frame.data).toBe(false);

    expect(frame.message).toBe("会话「x」不在");
  });

  it("叫一个控制器上没有的名字：落进 not-found / procedure-missing", async () => {
    const router = createHostApiRouter({
      controllers: [{ "session.history": history }],
    });

    const error = await failureOf(router, "session.nope", {});
    const frame = frameOf(router, error, "session.nope", {});

    expect(frame.data.hostCode).toBe("procedure-missing");
    expect(frame.data.hostCategory).toBe("not-found");
  });
});
