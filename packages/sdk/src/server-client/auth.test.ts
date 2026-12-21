import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { createTRPCClient, createWSClient, getUntypedClient, wsLink } from "@trpc/client";
import type { AnyRouter } from "@trpc/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { localToken } from "../modules/credential/local.js";
import { pathsFor } from "../app/paths.js";
import type { Paths } from "../app/App.js";
import { ensureHost } from "./ensureHost.js";
import { connectHostApi } from "./connectHostApi.js";
import { clientErrorOf, isClientError } from "./errors.js";
import { isProcessAlive } from "./index.js";

const HOST_ENTRY = fileURLToPath(new URL("../../../host/dist/cli.js", import.meta.url));

const DENIED = "宿主访问令牌无效";

let host: {
  readonly dir: string;
  readonly paths: Paths;
  readonly url: string;
  readonly pid: number;
};

beforeAll(async () => {
  const dir = await mkdtemp(join(tmpdir(), "agents-auth-"));
  const paths = pathsFor(dir);
  const at = await ensureHost(paths, { entry: HOST_ENTRY });
  host = { dir, paths, url: at.info.url, pid: at.info.pid };
}, 30_000);

afterAll(async () => {
  await stopHost(host.pid);
  await rm(host.dir, { recursive: true, force: true });
});

async function stopHost(pid: number): Promise<void> {
  if (!isProcessAlive(pid)) return;
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    return;
  }
  try {
    await waitFor(() => !isProcessAlive(pid), `宿主 ${String(pid)} 收尾退出`, 10_000);
  } catch {
    try {
      process.kill(pid, "SIGKILL");
    } catch {}
    await waitFor(() => !isProcessAlive(pid), `宿主 ${String(pid)} 被 SIGKILL 收掉`, 10_000);
  }
}

async function waitFor(probe: () => boolean, what: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (probe()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`等「${what}」超时（${String(timeoutMs)}ms）`);
}

async function failureOf(call: () => Promise<unknown>): Promise<unknown> {
  return call().then(
    () => undefined,
    (cause: unknown) => cause,
  );
}

describe("这条连接上的令牌", () => {
  it("没带令牌、带一个空串：一次调用都不放行，答的是 auth / unauthorized 与宿主那一句", async () => {
    const socket = createWSClient({ url: host.url });
    const raw = getUntypedClient(
      createTRPCClient<AnyRouter>({ links: [wsLink({ client: socket })] }),
    );
    const bare = await failureOf(() => raw.query("host.initialize", undefined));
    await socket.close();

    expect(isClientError(clientErrorOf(bare))).toBe(true);
    expect(clientErrorOf(bare).code).toBe("unauthorized");
    expect(clientErrorOf(bare).category).toBe("auth");

    expect(clientErrorOf(bare).message).toBe(DENIED);

    const empty = await connectHostApi(host.url, { token: "" });
    try {
      const error = await failureOf(() => empty.api["host.initialize"].query(undefined));
      expect(isClientError(error)).toBe(true);
      expect((error as { code: string }).code).toBe("unauthorized");
      expect((error as { category: string }).category).toBe("auth");
      expect((error as { message: string }).message).toBe(DENIED);
    } finally {
      await empty.close();
    }
  }, 30_000);

  it("带上 run/token 那一串：照常通，答得出控制器名单", async () => {
    const token = localToken(host.paths.tokenFile);
    expect(token).not.toBe("");

    const client = await connectHostApi(host.url, { token });
    try {
      await expect(client.api["host.initialize"].query(undefined)).resolves.toHaveProperty(
        "procedures",
        expect.arrayContaining(["session.history"]),
      );
    } finally {
      await client.close();
    }
  }, 30_000);
});
