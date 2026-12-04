// 现场转储那三件刻意的事：写什么、留几份、写不成怎么办。
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  Agent,
  AgentNS,
  AgentError,
  Message,
  Model,
  type ModelDeclaration,
} from "@ai-zen/agents-core";
import { afterEach, describe, expect, it } from "vitest";

import { CrashDump } from "./crash-dump.js";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** 一个不肯回话的模型：这里只要一个带 id 与声明的实例，请求永远不发 */
class IdleModel extends Model {
  readonly id = "model-1";
  readonly declaration: ModelDeclaration = { input: ["text"], tools: true };

  async *run(): AsyncIterable<never> {}

  protected formatBody(): unknown {
    return {};
  }

  protected async post(): Promise<AsyncIterable<unknown>> {
    return (async function* () {})();
  }

  protected formatStream(): AsyncIterable<never> {
    return (async function* () {})();
  }

  protected formatError(error: unknown): AgentError {
    return new AgentError("request-failed", String(error));
  }
}

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "crash-dump-"));
  dirs.push(dir);
  return dir;
}

const asked = new Message({
  id: "m-asked",
  role: AgentNS.Role.User,
  status: AgentNS.MessageStatus.Completed,
  content: "把这一步跑一遍",
});

/** 出错的 agent：消息里先放一条「问」、一条带着工具调用的 assistant、一条失败的 tool 结果 */
function failingAgent() {
  const agent = new Agent({
    model: new IdleModel(),
    messages: [],
  }) as Agent & { definition?: { id: string } };
  agent.messages.push(
    asked,
    new Message({
      id: "m-call",
      role: AgentNS.Role.Assistant,
      status: AgentNS.MessageStatus.Completed,
      content: "",
      tool_calls: [{ id: "call-1", type: "function", function: { name: "exec", arguments: "{}" } }],
    }),
    new Message({
      id: "m-broken",
      role: AgentNS.Role.Tool,
      status: AgentNS.MessageStatus.Error,
      content: "命令跑挂了",
      tool_call_id: "call-1",
    } as never),
  );
  return agent;
}

describe("CrashDump", () => {
  it("写四块：这一段是谁、失败现场、发出去的请求、此刻的消息", async () => {
    const dir = join(tempDir(), "crash");
    const dump = new CrashDump({ dir, onError: () => {} });
    const agent = failingAgent();

    dump.remember("s-1", {
      params: { temperature: 0.2 },
      tools: [{ type: "function", function: { name: "exec" } } as never],
      messages: [asked],
    });

    const file = await dump.write({
      sessionId: "s-1",
      agent,
      error: new AgentError("request-failed", "连不上"),
      message: agent.messages.at(-1),
      hostVersion: "0.2.0-test",
      now: 1_800_000_000_000,
    });

    expect(file).toBe(join(dir, "s-1-1800000000000.json"));
    const dump2 = JSON.parse(readFileSync(file!, "utf8")) as Record<string, any>;

    expect(dump2).toMatchObject({
      capturedAt: new Date(1_800_000_000_000).toISOString(),
      hostVersion: "0.2.0-test",
      session: { sessionId: "s-1", model: { id: "model-1" } },
      failure: {
        error: { name: "AgentError", code: "request-failed", message: "连不上" },
        messageId: "m-broken",
      },
      request: { params: { temperature: 0.2 }, tools: ["exec"] },
    });
    // 发出去的那一份与喂进去的是同一批消息（逐字段相同）
    expect(dump2.request.messages).toEqual([asked]);
    // 工具调用从前面那条 assistant 里找回来：名字、参数、结果都在
    expect(dump2.failure.toolCall).toMatchObject({ id: "call-1" });
    expect(dump2.failure.toolCall.function.name).toBe("exec");
    // 此刻的消息全量：失败那条只能是 error，它从没发出去过
    expect(dump2.live.messages.map((message: { id: string }) => message.id)).toEqual([
      "m-asked",
      "m-call",
      "m-broken",
    ]);
  });

  it("没有请求现场时 `request` 是 null，不是空对象（不许拿一个看起来像的值顶上）", async () => {
    const dir = join(tempDir(), "crash");
    const dump = new CrashDump({ dir, onError: () => {} });

    const file = await dump.write({
      sessionId: "s-2",
      agent: failingAgent(),
      error: new Error("没发出去就炸了"),
      hostVersion: "0.2.0-test",
      now: 1,
    });

    const written = JSON.parse(readFileSync(file!, "utf8")) as Record<string, any>;
    expect(written.request).toBeNull();
    // 不是 Error 的也能写（`value` 那一格），不许折成 `{}`
    expect(written.failure.error).toMatchObject({ message: "没发出去就炸了" });
  });

  it("留最近几份：超份的从最老的删，刚写的那一份一定留", async () => {
    const dir = join(tempDir(), "crash");
    const dump = new CrashDump({ dir, onError: () => {}, keepFiles: 2 });
    const agent = failingAgent();

    for (const now of [1_000, 2_000, 3_000]) {
      await dump.write({
        sessionId: `s-${now}`,
        agent,
        error: new Error("x"),
        hostVersion: "v",
        now,
      });
    }

    // 份数封顶生效：刚写下的那一份一定在（这一格由实现直接传进去，不靠排序推）
    const names = readdirSync(dir).sort();
    expect(names).toHaveLength(2);
    expect(names).toContain(`s-3000-3000.json`);
    // 另一个位置留的是谁不钉：三份往往在同一毫秒写下，修改时间并列，删哪个都行
  });

  it("目录写不进去：交回 null、走 onError，不抛", async () => {
    const dir = join(tempDir(), "crash");
    // 拿一个文件占住这个名字，`mkdir` 一定失败
    writeFileSync(dir, "not a directory");

    const errors: string[] = [];
    const dump = new CrashDump({ dir, onError: (_error, what) => errors.push(what) });

    const file = await dump.write({
      sessionId: "s-1",
      agent: failingAgent(),
      error: new Error("x"),
      hostVersion: "v",
      now: 1,
    });

    expect(file).toBeNull();
    expect(errors).toEqual(["crash-dump"]);
  });
});
