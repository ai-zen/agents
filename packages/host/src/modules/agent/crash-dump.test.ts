/**
 * 出错时那一个文件（`writeCrashDump`）。
 *
 * 钉两件事：消息数组真的写进去了；`Error` 摊开之后读得出来 —— `JSON.stringify` 默认把它折成
 * `{}`，那样文件里最该读的一格就没了。
 */

import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, basename } from "node:path";

import {
  Agent,
  AgentError,
  AgentNS,
  Message,
  Model,
  type ModelDeclaration,
} from "@ai-zen/agents-core";
import { afterEach, describe, expect, it } from "vitest";

import { writeCrashDump } from "./crash-dump.js";

const roots: string[] = [];

/** 一次用例一个临时根，`logs/crash` 是它下面的落点 */
function crashDir(): string {
  const root = mkdtempSync(join(tmpdir(), "crash-"));
  roots.push(root);
  return join(root, "logs", "crash");
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** 不连网的模型桩：这些用例一个请求都不发 */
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

  protected async *formatStream(): AsyncIterable<never> {}

  protected formatError(error: unknown): AgentError {
    return error instanceof AgentError ? error : new AgentError("request-failed", String(error));
  }
}

/** 一段手里有一条消息的会话 */
function agentWith(messageId: string): Agent {
  const agent = new Agent({ model: new IdleModel() });
  agent.append(
    new Message({
      id: messageId,
      role: AgentNS.Role.User,
      status: AgentNS.MessageStatus.Completed,
      content: "把这一步跑一遍",
    }),
  );
  return agent;
}

describe("writeCrashDump", () => {
  it("消息数组写进目录下的一个文件，错误摊开成可读的那几格", async () => {
    const dir = crashDir();
    const file = await writeCrashDump({
      dir,
      sessionId: "s-1",
      agent: agentWith("m-1"),
      error: new AgentError("stream-failed", "流断了"),
    });

    expect(file.startsWith(join(dir, "s-1-"))).toBe(true);
    expect(readdirSync(dir)).toEqual([basename(file)]);
    const written = JSON.parse(readFileSync(file, "utf8")) as {
      error: { code?: string; message: string };
      messages: AgentNS.Message[];
    };
    expect(written.messages.map((message) => message.id)).toEqual(["m-1"]);
    expect(written.error).toMatchObject({ code: "stream-failed", message: "流断了" });
  });

  it("`cause` 链也在：外层那句只是「流断了」，说明白原因的是它里面那一层", async () => {
    const dir = crashDir();
    // 真实形状：厂商拒了，`AgentError` 包着那个带 HTTP 状态与响应体的错误
    const caused = Object.assign(new Error("HTTP 500: the endpoint is down"), { status: 500 });
    const file = await writeCrashDump({
      dir,
      sessionId: "s-2",
      agent: agentWith("m-2"),
      error: new AgentError("request-failed", "流断了", { cause: caused }),
    });

    const written = JSON.parse(readFileSync(file, "utf8")) as {
      error: { name: string; message: string; cause?: { message?: string; status?: number } };
    };
    expect(written.error).toMatchObject({ name: "AgentError", message: "流断了" });
    expect(written.error.cause).toMatchObject({
      message: "HTTP 500: the endpoint is down",
      status: 500,
    });
  });

  it("目录写不进去：抛出去，由调用方那一拍接住", async () => {
    const root = mkdtempSync(join(tmpdir(), "crash-"));
    roots.push(root);
    const dir = join(root, "crash");
    // 拿一个文件占住这个名字：`mkdir` 于是一定失败
    writeFileSync(dir, "x");

    await expect(
      writeCrashDump({ dir, sessionId: "s-1", agent: agentWith("m-1"), error: new Error("x") }),
    ).rejects.toThrow();
  });
});
