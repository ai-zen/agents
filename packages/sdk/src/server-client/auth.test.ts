/**
 * 跨进程真流程：起一台真宿主，看「这条连接上带着的那串令牌认不认」在两端各是什么样。
 *
 * 这是 `TRD.md` §13 要的那一条（起宿主、连上、来回一次），也是这一层唯一一处能证明鉴权真的过线的
 * 地方：`listen()` 那一侧验的是路由器里的闸，这一侧验的是宿主把令牌写进 `v2/run/token`、客户端把它
 * 从同一个数据根读走、交到握手那一帧里、宿主再拿它去凭证域问 —— 中间任何一格接错，真进程上都表现为
 * 「调用不通」，而两边都没有一句别的报错。
 *
 * 三种处境分得开：**没带**（握手那一帧里没有那一格，第三方客户端与不走本仓的那一条路就是这个样子）、
 * **带了空串**（读到了一个空文件）、**带对了**（本机那一串）。前两种必须落到 `auth` / `unauthorized`
 * 与宿主那一句成品句上，不许出现「本机回环就放行」这种旁路 —— 宿主的地址在 `127.0.0.1` 上，回环
 * 放行等于这一层根本没有鉴权。
 *
 * 宿主是真的（`packages/host/dist/cli.js`，`pnpm -r build` 之后才有），端口 0 让系统挑。
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { createTRPCClient, createWSClient, getUntypedClient, wsLink } from "@trpc/client";
import type { AnyRouter } from "@trpc/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { localToken } from "../modules/credential/local.js";
import { pathsFor, type HostPaths } from "../host/paths.js";
import { ensureHost } from "./ensureHost.js";
import { connectHostApi } from "./connectHostApi.js";
import { clientErrorOf, isClientError } from "./errors.js";
import { isProcessAlive } from "./index.js";

/** 真宿主那一份入口（`packages/host/package.json` 的 `exports["."]` 指的也是它） */
const HOST_ENTRY = fileURLToPath(new URL("../../../host/dist/cli.js", import.meta.url));

/** 宿主拒人时那一句：客户端拿到它就上屏，所以这里逐字对（`server/trpc.ts` 的 `TOKEN_REJECTED`） */
const DENIED = "宿主访问令牌无效";

/** 这一份用例起的那一台：一个临时数据根、它的路径、它写下的地址与 pid */
let host: { readonly dir: string; readonly paths: HostPaths; readonly url: string; readonly pid: number };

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

/** 收掉一台宿主：先 SIGTERM（它自己会关库、清发现文件），轮询到进程真的没了；十秒还不走就 SIGKILL 再等 */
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
    } catch {
      // 就在这一下之前退了
    }
    await waitFor(() => !isProcessAlive(pid), `宿主 ${String(pid)} 被 SIGKILL 收掉`, 10_000);
  }
}

/** 轮询到 `probe` 为真；到上界就抛，绝不空等一个固定时长 */
async function waitFor(probe: () => boolean, what: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (probe()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`等「${what}」超时（${String(timeoutMs)}ms）`);
}

/** 一次调用失败折出来的那一格；真成功了就是 `undefined` */
async function failureOf(call: () => Promise<unknown>): Promise<unknown> {
  return call().then(
    () => undefined,
    (cause: unknown) => cause,
  );
}

describe("这条连接上的令牌", () => {
  it("没带令牌、带一个空串：一次调用都不放行，答的是 auth / unauthorized 与宿主那一句", async () => {
    // ① 没带：握手那一帧里没有 `token` 那一格（第三方客户端、或者不走本仓的那一条路就是这个样子）
    const socket = createWSClient({ url: host.url });
    const raw = getUntypedClient(
      createTRPCClient<AnyRouter>({ links: [wsLink({ client: socket })] }),
    );
    const bare = await failureOf(() => raw.query("host.initialize", undefined));
    await socket.close();

    expect(isClientError(clientErrorOf(bare))).toBe(true);
    expect(clientErrorOf(bare).code).toBe("unauthorized");
    expect(clientErrorOf(bare).category).toBe("auth");
    // 句子是宿主那一句成品句：客户端这一侧不重渲染、也不换成 tRPC 那句英文
    expect(clientErrorOf(bare).message).toBe(DENIED);

    // ② 带了、但是空串：客户端那一层交上来的就是一格空串（`v2/run/token` 被清空了的样子）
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

  it("带上 run/token 那一串：照常通，答得出过程表", async () => {
    const token = localToken(host.paths.tokenFile);
    expect(token).not.toBe("");

    const client = await connectHostApi(host.url, { token });
    try {
      // 握手那一条 query 是这个数据根上真的答得出来的东西：过程表里有 `session.history`
      await expect(client.api["host.initialize"].query(undefined)).resolves.toHaveProperty(
        "procedures",
        expect.arrayContaining(["session.history"]),
      );
    } finally {
      await client.close();
    }
  }, 30_000);
});
