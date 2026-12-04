/**
 * 出错那一刻的现场，在真宿主里跑一趟：端点回 500 → 会话出错 → `logs/crash/` 下有一份 JSON。
 *
 * 为什么要在真宿主里验：`writeCrashDump` 与观察者两处各有单测，但「这两个半截真的接上了」只有
 * 真跑一次才说得清 —— 写盘是 `failed` 那一拍叫起来的，那之间隔着一整趟模型调用。
 *
 * 断言四层：文件在 `logs/crash/` 下且只有一份；里面是这一段此刻的消息（含失败的那条）；错误读得
 * 出来；路径到了客户端（一条会话内通知），且再撞一次时界面上仍只有一条、指新那份。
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
import { CRASH_DUMP_NOTICE_CODE } from "./modules/agent/crash-notice.js";
import { workspaceTable } from "./modules/workspace/table.js";

/** 端点回什么不重要：它一次都没成功过 */
const FAILURE = { status: 500, message: "端点炸了" };
/** 问出去的那句话：它必须出现在那份消息里 */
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
    return this.call<T>("mutation", path, input);
  }

  query<T>(path: string, input: unknown): Promise<T> {
    return this.call<T>("query", path, input);
  }

  private call<T>(method: "query" | "mutation", path: string, input: unknown): Promise<T> {
    this.id += 1;
    const id = this.id;
    const answered = new Promise<Envelope>((resolve) => this.waiting.set(id, resolve));
    this.socket.send(JSON.stringify({ id, jsonrpc: "2.0", method, params: { path, input } }));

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

/** 一份现场里这条用例要读的那几格 */
interface CrashDumpFile {
  readonly error: { readonly code?: string; readonly message: string };
  readonly messages: readonly {
    readonly id: string;
    readonly status?: string;
    readonly content: unknown;
  }[];
}

/**
 * 已经写完的那几份。写是异步的：目录里刚出现文件名时内容可能还没落地，解析不出来的就当还没写完。
 */
function finishedDumps(dir: string): Array<{ name: string; dump: CrashDumpFile }> {
  const files: Array<{ name: string; dump: CrashDumpFile }> = [];
  for (const name of readdirSync(dir).filter((entry) => entry.endsWith(".json"))) {
    try {
      files.push({
        name,
        dump: JSON.parse(readFileSync(join(dir, name), "utf8")) as CrashDumpFile,
      });
    } catch {
      // 还在写
    }
  }
  return files;
}

/** 通知过 wire 的那几格（与 `notice/types.ts` 同形，只留这条用例读的） */
interface NoticeWire {
  readonly level: string;
  readonly code: string;
  readonly message: string;
  readonly durationMs: number | null;
  readonly sessionId: string | null;
}

/** 只看转储那一码：同一段会话上还可能有别的通知（起名失败也是一条） */
function crashNotices(notices: readonly NoticeWire[]): NoticeWire[] {
  return notices.filter((notice) => notice.code === CRASH_DUMP_NOTICE_CODE);
}

describe("出错时的现场", () => {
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

  it("端点回 500：logs/crash 下有一份带消息的现场，路径也到了界面", async () => {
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
    // 等「能解析出来」而不是「有文件了」：写是异步的，目录里刚出现名字时内容可能还没落地
    await vi.waitFor(
      () => {
        expect(finishedDumps(crashDir)).toHaveLength(1);
      },
      { timeout: 20_000, interval: 50 },
    );

    const [{ name, dump }] = finishedDumps(crashDir);
    expect(name.startsWith(sessionId)).toBe(true);
    // 文件里是这一段此刻的消息：问出去的那句在，失败的那条也在
    expect(dump.messages.some((message) => JSON.stringify(message.content).includes(ASKED))).toBe(
      true,
    );
    expect(dump.messages.some((message) => message.status === "error")).toBe(true);
    // 错误读得出来（`JSON.stringify` 默认会把它折成 `{}`，这一格是那个 replacer 保住的东西）
    expect(dump.error.code).toBe("request-failed");
    expect(dump.error.message).toContain(String(FAILURE.message));

    // 路径到了用户看得见的地方：一条会话内通知，而它指的正是刚写下的那份
    const notices = crashNotices(await client.query<NoticeWire[]>("notice.list", { sessionId }));
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({
      level: "warning",
      sessionId,
      // 永久留到用户自己清：路径是事后才用得到的
      durationMs: null,
    });
    expect(notices[0]!.message).toContain(join(crashDir, name));

    // 再撞一次：第二份落盘，界面上仍然只有一条，指的是新落下的那份
    await client.mutation("runtime.agent.send", {
      workspaceId,
      agentId: "default",
      sessionId,
      content: "再跑一句。",
      messageId: randomUUID(),
    });
    await vi.waitFor(
      () => {
        expect(finishedDumps(crashDir)).toHaveLength(2);
      },
      { timeout: 20_000, interval: 50 },
    );
    // 哪一份是新的：文件名末尾就是写下它的时刻
    const newest = finishedDumps(crashDir)
      .map(({ name: file }) => ({ file, at: Number(file.replace(/^.*-(\d+)\.json$/, "$1")) }))
      .sort((left, right) => right.at - left.at)[0]!.file;
    await vi.waitFor(
      async () => {
        const current = crashNotices(
          await client.query<NoticeWire[]>("notice.list", { sessionId }),
        );
        expect(current).toHaveLength(1);
        expect(current[0]!.message).toContain(newest);
      },
      { timeout: 20_000, interval: 50 },
    );
  }, 90_000);
});
