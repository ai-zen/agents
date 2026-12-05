/**
 * 宿主级验收：一次调用失败之后，原文还留得住 —— 一份在出网那一帧里（给客户端分支与上屏），
 * 一份在 `host.log` 里（给查事故的人，含栈）。
 *
 * 为什么要这一条：`/sessions` 那次事故的病灶正是这里没有东西。库里有 11 行旧形状的会话数据，
 * 撞上 `session.list` 的输出校验就抛；那是个普通 `ZodError`，出网那一层按自己的规矩回一句固定的
 * 「宿主内部出错，这次调用没有完成」；而注释写着「原始错误的去处是日志 —— tRPC 把它交给适配器上
 * 的 `onError`」，那一格却没接。于是原文哪儿都没有：`host.log` 里连栈都查不到。
 *
 * 两条用例各钉一件：
 * 1. 输出校验失败**认得出来**（`hostCode: "output_invalid"`，不是含混的「内部 bug」），而且
 *    说得出是哪一格不对；
 * 2. 一个普通异常（这里是磁盘上那份坏掉的 `agents/broken.json` 被 `JSON.parse` 抛出来）在日志里
 *    留着原始 message 与 stack —— `{ error }` 直接落盘只会写出 `{"error":{}}`，这一条钉的就是
 *    那个空对象不再出现。
 *
 * 数据全部在临时目录里造：坏掉的那一行与坏掉的那个文件都必须在 `HostApp.open()` 之前写进去，
 * 它们才是「旧数据撞上新契约」那个真实处境的起点。
 */

import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";

import { HostApp } from "./app.js";
import { openDatabase } from "./infra/db.js";
import { hostPaths } from "./infra/paths.js";
import { sessionTable } from "./modules/session/table.js";
import type { SessionRecord } from "./modules/session/types.js";
import { workspaceTable } from "./modules/workspace/table.js";

/** 那一行会话的名字来源，是四个合法值之外的一个：旧形状的库就是长这样 */
const LEGACY_NAME_SOURCE = "legacy";

/** 坏掉的定义文件：`JSON.parse` 抛的原文（`original` 与日志里都该有它） */
const BROKEN_AGENT = "broken";

/** tRPC over WebSocket 的一帧。错误那一格要读到 `data`，所以比别处的用例多描两层 */
interface Envelope {
  readonly id: number | null;
  readonly result?: { readonly type?: string; readonly data?: unknown };
  readonly error?: {
    readonly message?: string;
    readonly code?: number;
    readonly data?: Record<string, unknown>;
  };
}

/** 一次失败在客户端这一侧长什么样：那一句话与 `data` 那几格 */
interface Rejection {
  readonly message: string;
  readonly data: Record<string, unknown>;
}

/** 只做「调一次、拿一次答复」的连接 */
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
    // 带 `connectionParams=1` 时服务端才等握手帧再建上下文：凭证只在那一帧上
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

  /** 调一次，并在它被拒时把那一帧原样交回来 */
  async reject(
    method: "query" | "mutation",
    path: string,
    input: unknown,
  ): Promise<Rejection> {
    this.id += 1;
    const id = this.id;
    const answered = new Promise<Envelope>((resolve) => this.waiting.set(id, resolve));
    this.socket.send(JSON.stringify({ id, jsonrpc: "2.0", method, params: { path, input } }));

    const message = await answered;
    this.waiting.delete(id);
    const failure = message.error;
    if (failure === undefined) throw new Error(`"${path}" 本该被拒，却回了 ${String(message.result)}`);

    return { message: failure.message ?? "", data: failure.data ?? {} };
  }

  close(): void {
    this.socket.close();
  }
}

describe("失败出网与日志：原文留得住", () => {
  /** 有那一行旧形状数据的项目 */
  const workspaceId = randomUUID();
  let dataRoot: string;
  let previousHome: string | undefined;
  let app: HostApp;
  let client: HostClient;

  /** 宿主日志此刻的内容；文件还没建出来时算空的（日志流是懒开的） */
  const logText = (): string => {
    try {
      return readFileSync(join(hostPaths(dataRoot).logs, "host.log"), "utf8");
    } catch {
      return "";
    }
  };

  beforeAll(async () => {
    dataRoot = mkdtempSync(join(tmpdir(), "ai-zen-host-errors-"));

    // 配置取最小的一份：这两条用例一次模型都不请求，出错的都发生在请求之前
    writeFileSync(
      join(dataRoot, "config.json"),
      JSON.stringify({ endpoints: [], models: [], language: "zh" }, null, 2),
    );

    // 坏掉的 AgentDefinition：文件在、但不是 JSON。宿主读它的那一刻抛的是 `SyntaxError`
    mkdirSync(join(dataRoot, "agents"), { recursive: true });
    writeFileSync(join(dataRoot, "agents", `${BROKEN_AGENT}.json`), '{ "id": "broken", ');

    // 旧形状的那一行：`nameSource` 是四个合法值之外的一个，其余各格齐全 —— 于是 `session.list`
    // 只可能因为这一格被输出校验拒掉
    const cwd = join(dataRoot, "project");
    mkdirSync(cwd, { recursive: true });
    const db = openDatabase(join(dataRoot, "ai-zen.db"));
    workspaceTable(db).put({ id: workspaceId, name: "旧数据项目", cwd, createdAt: Date.now() });
    sessionTable(db).put({
      id: randomUUID(),
      workspaceId,
      name: "上一版留下的会话",
      nameSource: LEGACY_NAME_SOURCE,
      pinned: false,
      agentId: "default",
      modelId: null,
      thinkingLevel: null,
      autoHandoff: false,
      lineage: null,
      handoffThreshold: null,
      guardThreshold: null,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    } as unknown as SessionRecord);
    db.close();

    process.env.AI_ZEN_DIR = dataRoot;
    // 用户主目录那几层也指到临时目录：否则这条用例会去读开发机的 `~/.agents/skills`
    previousHome = process.env.HOME;
    process.env.HOME = join(dataRoot, "home");

    app = await HostApp.open({ port: 0 });
    await app.start();
    const token = readFileSync(join(dataRoot, "run", "token"), "utf8").trim();
    client = await HostClient.connect(app.address.port, token);
  }, 60_000);

  afterAll(async () => {
    client?.close();
    await app?.stop();
    delete process.env.AI_ZEN_DIR;
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    rmSync(dataRoot, { recursive: true, force: true });
  }, 60_000);

  it("输出校验失败认得出：hostCode 说得出是哪一类，issues 说得出哪一格", async () => {
    const rejected = await client.reject("query", "session.list", { workspaceId });

    expect(rejected.data["hostCode"]).toBe("output_invalid");
    expect(rejected.data["errorName"]).toBe("ZodError");
    expect(rejected.data["path"]).toBe("session.list");
    // 哪一格不对：路径与那句话都在
    expect(String(rejected.data["issues"])).toContain("nameSource");
    // 说得出它认的是哪几个值：「四个合法值之外的那一个」正是那一行旧数据的毛病
    expect(String(rejected.data["issues"])).toContain("default");
    expect(String(rejected.data["original"])).toContain("nameSource");
    // 那一句话不再是固定的「宿主内部出错，这次调用没有完成」：它带着最具体的那一段
    expect(rejected.message).toContain("nameSource");
    // 栈不出网
    expect(rejected.data).not.toHaveProperty("stack");

    // 日志里有一条自己的说法，能与「宿主内部炸了」分开
    await vi.waitFor(
      () => {
        const log = logText();
        expect(log).toContain("tRPC call rejected at the output boundary");
        expect(log).toContain('"hostCode":"output_invalid"');
        expect(log).toContain('"path":"session.list"');
      },
      { timeout: 20_000, interval: 20 },
    );
  });

  it("宿主内部的意外异常：日志里有原始 message 与 stack，出网那一帧带着原文", async () => {
    const rejected = await client.reject("mutation", "session.create", {
      workspaceId,
      agentId: BROKEN_AGENT,
    });

    expect(rejected.data["hostCode"]).toBe("internal");
    expect(rejected.data["errorName"]).toBe("SyntaxError");
    const original = String(rejected.data["original"]);
    // 原文说的是「这份文件不是 JSON」，而不是一句「宿主内部出错」
    expect(original).toContain("JSON");
    expect(rejected.message).toContain(original);

    await vi.waitFor(
      () => {
        const log = logText();
        expect(log).toContain("tRPC call threw inside the host");
        expect(log).toContain('"path":"session.create"');
        // 原始那一句：与出网那一帧里的是同一句（日志那一份是 JSON 编码的，原文里的引号会被转义，
        // 所以只比它开头那一段 —— 那里没有引号）
        expect(log).toContain(original.slice(0, 30));
        // 类型与栈：`stack` 的头一行是「Name: message」，正文是那几行 `at …`
        expect(log).toContain('"stack":"SyntaxError');
        expect(log).toContain("at ");
        // 入参也在：复现一次要知道当时传了什么
        expect(log).toContain('"input":"{\\"workspaceId\\"');
      },
      { timeout: 20_000, interval: 20 },
    );
  });
});
