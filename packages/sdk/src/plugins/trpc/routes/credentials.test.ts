import { TRPCError } from "@trpc/server";
import { TRPC_ERROR_CODES_BY_KEY, getErrorShape } from "@trpc/server/unstable-core-do-not-import";
import { afterEach, describe, expect, it } from "vitest";

import { testbed, type McpTestbed } from "../../../../test/bed.js";
import { HostError } from "../../../app/errors.js";
import { createHostApiRouter, type HostApiRouter } from "../router.js";
import { credentialsRoutes } from "./credentials.js";

const opened: McpTestbed[] = [];

afterEach(async () => {
  for (const bed of opened.splice(0)) {
    await bed.app.stop();
    await bed.dispose();
  }
});

// createCaller 回来的是分段对象：caller.credentials.create(input)。
function procedureOf(caller: unknown, name: string): (input: unknown) => Promise<unknown> {
  let node: unknown = caller;
  for (const segment of name.split(".")) {
    node = (node as Record<string, unknown>)[segment];
  }
  return node as (input: unknown) => Promise<unknown>;
}

async function failureOf(call: Promise<unknown>): Promise<unknown> {
  return call.then(
    () => undefined,
    (cause: unknown) => cause,
  );
}

async function bedWithBootstrap(prefix: string): Promise<{
  bed: McpTestbed;
  router: HostApiRouter;
  ctx: { app: McpTestbed["app"]; token: string };
}> {
  const bed = await testbed(prefix);
  opened.push(bed);
  const bootstrap = await bed.app.credentials.create("bootstrap");
  const router = createHostApiRouter([credentialsRoutes]);
  return { bed, router, ctx: { app: bed.app, token: bootstrap.token } };
}

describe("credentials 管理路由", () => {
  it("create 返 { credential, token }；token 只有这一次拿得到，验得过", async () => {
    const { bed, router, ctx } = await bedWithBootstrap("agents-credentials-route-");
    const caller = router.createCaller(ctx) as unknown as {
      credentials: { create(input: { note: string }): Promise<Record<string, unknown>> };
    };

    const created = await caller.credentials.create({ note: "laptop" });

    expect(Object.keys(created).sort()).toEqual(["credential", "token"]);
    const credential = created.credential as { id: string; note: string; revoked_at: unknown };
    expect(credential.note).toBe("laptop");
    expect(credential.revoked_at).toBeNull();
    expect((await bed.app.credentials.verify(created.token as string))?.id).toBe(credential.id);
  });

  it("list 返 { credentials }，新建的那一条在里面", async () => {
    const { router, ctx } = await bedWithBootstrap("agents-credentials-route-");
    const caller = router.createCaller(ctx) as unknown as {
      credentials: {
        create(input: { note: string }): Promise<{ credential: { id: string } }>;
        list(): Promise<Record<string, unknown>>;
      };
    };

    const created = await caller.credentials.create({ note: "laptop" });
    const listed = await caller.credentials.list();

    expect(Object.keys(listed)).toEqual(["credentials"]);
    const ids = (listed.credentials as { id: string }[]).map((row) => row.id);
    expect(ids).toContain(created.credential.id);
  });

  it("revoke 返 { credential }；重复撤销保留首次的 revoked_at，之后 token 验不过", async () => {
    const { bed, router, ctx } = await bedWithBootstrap("agents-credentials-route-");
    const caller = router.createCaller(ctx) as unknown as {
      credentials: {
        create(input: { note: string }): Promise<{ credential: { id: string }; token: string }>;
        revoke(input: { credential_id: string }): Promise<Record<string, unknown>>;
      };
    };

    const created = await caller.credentials.create({ note: "laptop" });
    const revoked = await caller.credentials.revoke({ credential_id: created.credential.id });

    expect(Object.keys(revoked)).toEqual(["credential"]);
    const credential = revoked.credential as { revoked_at: unknown };
    expect(credential.revoked_at).toEqual(expect.any(Number));
    expect(await bed.app.credentials.verify(created.token)).toBeUndefined();

    const again = await caller.credentials.revoke({ credential_id: created.credential.id });
    expect((again.credential as { revoked_at: unknown }).revoked_at).toBe(credential.revoked_at);
  });

  it("revoke 不认识的 id：落进 not-found / credential-missing", async () => {
    const { router, ctx } = await bedWithBootstrap("agents-credentials-route-");
    const call = { credential_id: "nowhere" };

    const error = await failureOf(
      procedureOf(router.createCaller(ctx), "credentials.revoke")(call),
    );

    expect(error).toBeInstanceOf(TRPCError);
    expect((error as TRPCError).cause).toBeInstanceOf(HostError);
    expect(((error as TRPCError).cause as HostError).code).toBe("credential-missing");

    const frame = getErrorShape({
      config: router._def._config,
      error: error as Parameters<typeof getErrorShape>[0]["error"],
      path: "credentials.revoke",
      type: "mutation",
      input: call,
      ctx,
    });
    expect(frame.code).toBe(TRPC_ERROR_CODES_BY_KEY.NOT_FOUND);
    expect(frame.data.hostCode).toBe("credential-missing");
    expect(frame.data.hostCategory).toBe("not-found");
  });
});
