/**
 * 出错那一刻的现场转储，在真宿主里跑一趟：端点回 500 → 会话出错 → `logs/crash/` 下有一份 JSON。
 *
 * 为什么要在真宿主里验：`CrashDump` 与观察者两处各有单测，但「这两个半截真的接上了」只有真跑一次
 * 才说得清 —— 请求现场是 `request-ready` 那一拍记下的，失败是 `failed` 那一拍来的，两者之间隔着
 * 一整趟模型调用。
 *
 * 断言分三层，缺一层这条链就断在别处：
 * - 文件在 `logs/crash/` 下，且只有一份；
 * - 文件里 `request.messages` 含真正问出去的那句（模型收到了什么，这是唯一证据）；
 * - `failure` 指出是哪条消息出的错、错误码是什么，而那条消息从没发出去过（只在 `live` 里）。
 */

import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startFakeLlm, type FakeLlm } from "@ai-zen/fake-llm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";

import { HostApp } from "./app.js";
import { openDatabase } from "./infra/db.js";
import { workspaceTable } from "./modules/workspace/table.js";

/** 端点回什么不重要：它一次都没成功过 */
const FAILURE = { status: 500, message: "端点炸了" };
/** 问出去的那句话：它必须出现在转储的 `request.messages` 里 */
const ASKED = "跑一句看看。";

/** tRPC over WebSocket 的一帧。协议只有这么几格，`@trpc/client` 不在依赖里 */
interface Envelope {
  readonly id: number | null;
  readonly result?: { readonly type?: string; readonly data?: unknown };
  readonly error?: { readonly message?: string };
}

/** 只做 query / mutation 的连接 */
class HostClient {
  private id = 0;
  private readonly waiting = new Map<number, (message: Envelope) => void>();

  private constructor(private readonly socket: WebSocket) {
    socket.on("message", (raw) => {
      const message = JSON.parse(String(raw)) as Envelope;
      if (message.id === null) return;
      this.waiting.get(message.id)?.(message);
    });
  }

  static connect(port: number, token: string): Promise<HostClient> {
    const socket = new WebSocket(`ws://127.0.0.1:${port}?connectionParams=1`);
    return new Promise((resolve, reject) => {
      socket.once("error", reject);
      socket.once("open", () => {
        socket.send(
          JSON.stringify({
            id: null,
            jsonrpc: "2.0",
            method: "connectionParams",
            data: { token },
          }),
        );
        resolve(new HostClient(socket));
      });
    });
  }

  mutation<T>(path: string, input: unknown): Promise<T> {
    this.id += 1;
    const id = this.id;
    const answered = new Promise<Envelope>((resolve) => this.waiting.set(id, resolve));
    this.socket.send(
      JSON.stringify({ id, jsonrpc: "2.0", method: "mutation", params: { path, input } }),
    );

    return answered.then((message) => {
      this.waiting.delete(id);
      if (message.error !== undefined) throw new Error(message.error.message ?? "调用被拒");
      return message.result?.data as T;
    });
  }

  close(): void {
    this.socket.close();
  }
}

/** 一份转储里这条用例要读的那几格 */
interface CrashDumpFile {
  readonly session: { readonly sessionId: string; readonly model: { readonly id: string } };
  readonly failure: {
    readonly error: { readonly code?: string; readonly message: string };
    readonly messageId: string | null;
    readonly message: { readonly id: string; readonly status?: string } | null;
  };
  readonly request: {
    readonly tools: readonly string[];
    readonly messages: readonly { readonly role: string; readonly content: unknown }[];
  } | null;
  readonly live: { readonly messages: readonly { readonly id: string }[] };
}

describe("出错时的现场转储", () => {
  const workspaceId = randomUUID();
  let dataRoot: string;
  let previousHome: string | undefined;
  let llm: FakeLlm;
  let app: HostApp;
  let client: HostClient;

  beforeAll(async () => {
    dataRoot = mkdtempSync(join(tmpdir(), "ai-zen-crash-"));
    llm = await startFakeLlm({ failWith: FAILURE });

    writeFileSync(
      join(dataRoot, "config.json"),
      JSON.stringify(
        {
          endpoints: [{ id: "local", name: "Local", baseUrl: llm.baseUrl, apiKey: "local-key" }],
          models: [
            {
              id: "local-model",
              name: "Local",
              endpointId: "local",
              modelName: "local-model",
              family: "deepseek-chat",
              custom: true,
            },
          ],
          defaultModel: "local-model",
          language: "zh",
        },
        null,
        2,
      ),
    );

    mkdirSync(join(dataRoot, "agents"), { recursive: true });
    writeFileSync(
      join(dataRoot, "agents", "default.json"),
      JSON.stringify({
        id: "default",
        name: "Default Assistant",
        modelId: "local-model",
        tokenThresholds: { handoff: 1000, guard: 2000 },
        messages: [],
        permissions: {
          tools: { allow: ["*"] },
          skills: { allow: ["*"] },
          mcps: { allow: ["*"] },
          subagents: { allow: ["*"] },
        },
        custom: true,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      }),
    );

    const cwd = join(dataRoot, "project");
    mkdirSync(cwd, { recursive: true });
    const db = openDatabase(join(dataRoot, "ai-zen.db"));
    workspaceTable(db).put({ id: workspaceId, name: "用例项目", cwd, createdAt: Date.now() });
    db.close();

    process.env.AI_ZEN_DIR = dataRoot;
    previousHome = process.env.HOME;
    process.env.HOME = join(dataRoot, "home");

    app = await HostApp.open({ port: 0, exit: () => undefined });
    await app.start();
    const token = readFileSync(join(dataRoot, "run", "token"), "utf8").trim();
    client = await HostClient.connect(app.address.port, token);
  }, 60_000);

  afterAll(async () => {
    client?.close();
    await app?.stop();
    await llm?.close();
    delete process.env.AI_ZEN_DIR;
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    rmSync(dataRoot, { recursive: true, force: true });
  }, 60_000);

  it("端点回 500：logs/crash 下有一份能独立分析的现场，路径写进宿主日志", async () => {
    const created = await client.mutation<{ session: { id: string } }>("session.create", {
      workspaceId,
      agentId: "default",
    });
    const sessionId = created.session.id;
    await client.mutation("runtime.agent.wake", { sessionId });
    await client.mutation("runtime.agent.send", {
      workspaceId,
      agentId: "default",
      sessionId,
      content: ASKED,
      messageId: randomUUID(),
    });

    const crashDir = join(dataRoot, "logs", "crash");
    await vi.waitFor(
      () => {
        expect(readdirSync(crashDir).filter((name) => name.endsWith(".json"))).toHaveLength(1);
      },
      { timeout: 20_000, interval: 50 },
    );

    const [name] = readdirSync(crashDir).filter((entry) => entry.endsWith(".json"));
    expect(name!.startsWith(sessionId)).toBe(true);
    const dump = JSON.parse(readFileSync(join(crashDir, name!), "utf8")) as CrashDumpFile;

    // 这一份是谁的
    expect(dump.session).toMatchObject({ sessionId, model: { id: "local-model" } });

    // 模型收到了什么：问出去的那句话在里面，工具清单也留了名
    expect(dump.request).not.toBeNull();
    expect(
      dump.request!.messages.some((message) => JSON.stringify(message.content).includes(ASKED)),
    ).toBe(true);
    expect(dump.request!.tools).toContain("exec");

    // 哪一条失败了：那条 assistant 从没发出去过，只在 `live` 里
    expect(dump.failure.messageId).not.toBeNull();
    expect(dump.live.messages.some((message) => message.id === dump.failure.messageId)).toBe(true);
    expect(dump.failure.message?.status).toBe("error");
    // 错误码归的是「请求失败」那一格（这一趟连响应头都没拿到）
    expect(dump.failure.error.code).toBe("request-failed");
    expect(dump.failure.error.message).toContain(String(FAILURE.message));

    // 路径写进宿主日志：界面上看不到转储，但找得到它
    const log = readFileSync(join(dataRoot, "logs", "host.log"), "utf8");
    expect(log).toContain(name!);
  }, 60_000);
});
