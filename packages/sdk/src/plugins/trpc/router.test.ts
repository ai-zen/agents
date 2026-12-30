import { TRPC_ERROR_CODES_BY_KEY, getErrorShape } from "@trpc/server/unstable-core-do-not-import";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { HostError } from "../../app/errors.js";
import { coreIds, systemClock } from "../../app/ports.js";
import { Credentials } from "../credentials/Credentials.js";
import { MemoryStore } from "../memory-store/MemoryStore.js";
import { createHostApiRouter, type HostApiRouter } from "./router.js";
import { hostProcedure, hostStream, type ConnectionContext } from "./t.js";

const credentials = new Credentials({ store: new MemoryStore(), clock: systemClock, ids: coreIds });
const context: ConnectionContext = {
  app: { credentials } as unknown as ConnectionContext["app"],
  signal: new AbortController().signal,
  token: (await credentials.create("test")).token,
};

const input = z.object({ session_id: z.string() });
const output = z.object({});

const history = hostProcedure
  .input(input)
  .output(output)
  .query(() => ({}));

const missing = hostProcedure
  .input(input)
  .output(output)
  .query(() => {
    throw new HostError("session-missing", "会话「x」不在");
  });

const streamed = hostStream(z.object({ frame: z.string() }))
  .input(input)
  .subscription(async function* () {
    yield { frame: "一" };
  });

async function failureOf(router: HostApiRouter, name: string, input: unknown): Promise<unknown> {
  return procedureOf(
    router,
    name,
  )(input).then(
    () => undefined,
    (cause: unknown) => cause,
  );
}

// createCaller 回来的是分段对象：caller.session.history(input)。
function procedureOf(router: HostApiRouter, name: string): (input: unknown) => Promise<unknown> {
  let node: unknown = router.createCaller(context);
  for (const segment of name.split(".")) {
    node = (node as Record<string, unknown>)[segment];
  }
  return node as (input: unknown) => Promise<unknown>;
}

function frameOf(router: HostApiRouter, error: unknown, path: string, input: unknown) {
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
  it("路由里抛 HostError：那一帧的六格按分类算，句子是成品句", async () => {
    const router = createHostApiRouter([{ "session.history": missing }]);

    const call = { session_id: "x" };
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

  it("叫一个路由表里没有的名字：落进 not-found / procedure-missing", async () => {
    const router = createHostApiRouter([{ "session.history": history }]);

    const error = await failureOf(router, "session.nope", {});
    const frame = frameOf(router, error, "session.nope", {});

    expect(frame.data.hostCode).toBe("procedure-missing");
    expect(frame.data.hostCategory).toBe("not-found");
  });

  it("入参不合 route 上那份 schema：落进 invalid-params / input-invalid", async () => {
    const router = createHostApiRouter([{ "session.history": history }]);

    const error = await failureOf(router, "session.history", { session_id: 7 });
    const frame = frameOf(router, error, "session.history", { session_id: 7 });

    expect(frame.data.hostCode).toBe("input-invalid");
    expect(frame.data.hostCategory).toBe("invalid-params");
  });

  it("订阅那条路由：帧照常流出来，帧 schema 记在路由定义的 meta 上", async () => {
    const router = createHostApiRouter([{ "session.update": streamed }]);
    const opened = procedureOf(router, "session.update")({ session_id: "s1" }) as Promise<
      AsyncIterable<unknown>
    >;

    const frames: unknown[] = [];
    for await (const frame of await opened) {
      frames.push(frame);
    }

    expect(frames).toEqual([{ frame: "一" }]);
    expect(streamed._def.meta).toEqual({ frames: z.object({ frame: z.string() }) });
  });
});
