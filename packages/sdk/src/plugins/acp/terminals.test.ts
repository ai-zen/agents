import type { AgentNS } from "@ai-zen/agents-core";
import { describe, expect, it } from "vitest";

import { stderrLog } from "../../app/ports.js";
import { passThrough } from "../../app/translator/index.js";
import { acpFrameUpdatesOf, type AssetBytesOf } from "./dialect.js";
import { AsyncTerminals, finishedTaskOf } from "./terminals.js";

const bytesOf: AssetBytesOf = async () => undefined;

function message(overrides: Record<string, unknown>): AgentNS.Message {
  return { id: "m1", role: "user", content: "", ...overrides } as unknown as AgentNS.Message;
}

function resultMessage(fields: Record<string, unknown> = {}): AgentNS.Message {
  return message({
    source: { kind: "tool", label: "async_exec" },
    content: JSON.stringify({
      task: "async_exec",
      task_id: "async_exec-2",
      command: "pnpm test",
      stdout: "ok\n",
      stderr: "warn\n",
      exitCode: 0,
      message: "命令「pnpm test」已结束，退出码为 0。",
      ...fields,
    }),
  });
}

describe("finishedTaskOf：从异步任务结果消息里读出终态", () => {
  it("读得出 task_id、命令、输出与退出码", () => {
    expect(finishedTaskOf(resultMessage())).toEqual({
      task_id: "async_exec-2",
      command: "pnpm test",
      output: "ok\nwarn\n",
      exitCode: 0,
    });
  });

  it("不是 async_exec 推来的、坏 JSON、没有 task_id 的都不算", () => {
    expect(
      finishedTaskOf(message({ source: { kind: "agent", label: "甲" }, content: "{}" })),
    ).toBeUndefined();
    expect(
      finishedTaskOf(
        message({ source: { kind: "tool", label: "async_exec" }, content: "not json" }),
      ),
    ).toBeUndefined();
    expect(
      finishedTaskOf(message({ source: { kind: "tool", label: "async_exec" }, content: "{}" })),
    ).toBeUndefined();
  });

  it("输出过大（没有 stdout/stderr 字符串）时用 warning 文本，没有退出码时为 null", () => {
    const finished = finishedTaskOf(
      resultMessage({ stdout: undefined, stderr: undefined, warning: "输出太大", exitCode: null }),
    );
    expect(finished?.output).toBe("输出太大");
    expect(finished?.exitCode).toBeNull();
  });
});

describe("AsyncTerminals：异步任务按标准 ACP 后台终端播报", () => {
  it("开始：先 announce 一条 terminal_update，再给一份带 background 的 state_update 快照", () => {
    const terminals = new AsyncTerminals();
    terminals.noteForeground("s1", "running");

    expect(terminals.tasks("s1", [{ task_id: "async_exec-1", command: "pnpm test" }])).toEqual([
      { sessionUpdate: "terminal_update", terminalId: "async_exec-1", command: "pnpm test" },
      {
        sessionUpdate: "state_update",
        state: "running",
        background: [{ type: "terminal", terminalId: "async_exec-1" }],
      },
    ]);

    expect(terminals.background("s1")).toEqual([{ type: "terminal", terminalId: "async_exec-1" }]);
    expect(terminals.tasks("s1", [{ task_id: "async_exec-1", command: "pnpm test" }])).toEqual([]);
  });

  it("结束：终态 terminal_update（输出 base64、退出码）在前，移除该任务的快照在后；同一任务不再上榜", () => {
    const terminals = new AsyncTerminals();
    terminals.tasks("s1", [{ task_id: "async_exec-1", command: "pnpm test" }]);

    const updates = terminals.finish("s1", {
      task_id: "async_exec-1",
      command: "pnpm test",
      output: "ok\n",
      exitCode: 0,
    });
    expect(updates).toEqual([
      {
        sessionUpdate: "terminal_update",
        terminalId: "async_exec-1",
        command: "pnpm test",
        output: { data: Buffer.from("ok\n", "utf8").toString("base64") },
        exitStatus: { exitCode: 0 },
      },
      { sessionUpdate: "state_update", state: "idle", background: [] },
    ]);

    expect(terminals.finish("s1", { task_id: "async_exec-1", output: "", exitCode: 0 })).toEqual(
      [],
    );
    expect(terminals.tasks("s1", [{ task_id: "async_exec-1", command: "pnpm test" }])).toEqual([]);
  });

  it("从运行清单里消失又没有结果消息（例如被取消）：先补一条终态（不带退出码），再从快照里移除", () => {
    const terminals = new AsyncTerminals();
    terminals.tasks("s1", [
      { task_id: "async_exec-1", command: "sleep 30" },
      { task_id: "async_exec-2", command: "pnpm build" },
    ]);

    expect(terminals.tasks("s1", [{ task_id: "async_exec-2", command: "pnpm build" }])).toEqual([
      {
        sessionUpdate: "terminal_update",
        terminalId: "async_exec-1",
        command: "sleep 30",
        exitStatus: {},
      },
      {
        sessionUpdate: "state_update",
        state: "idle",
        background: [{ type: "terminal", terminalId: "async_exec-2" }],
      },
    ]);
  });

  it("各会话各记各的；forget 之后从零开始", () => {
    const terminals = new AsyncTerminals();
    terminals.tasks("s1", [{ task_id: "async_exec-1", command: "a" }]);
    terminals.tasks("s2", [{ task_id: "async_exec-2", command: "b" }]);
    expect(terminals.background("s1")).toEqual([{ type: "terminal", terminalId: "async_exec-1" }]);

    terminals.forget("s1");
    expect(terminals.background("s1")).toEqual([]);
    expect(terminals.tasks("s1", [{ task_id: "async_exec-1", command: "a" }])).toEqual([
      { sessionUpdate: "terminal_update", terminalId: "async_exec-1", command: "a" },
      {
        sessionUpdate: "state_update",
        state: "idle",
        background: [{ type: "terminal", terminalId: "async_exec-1" }],
      },
    ]);
  });
});

describe("标准 ACP v2 的翻译：只发标准更新，异步结果一定看得见", () => {
  const terminals = new AsyncTerminals();
  const context = { session_id: "s1", terminals };
  const fold = (update: unknown, withContext = true) =>
    acpFrameUpdatesOf(update, bytesOf, passThrough, stderrLog, withContext ? context : undefined);

  it("流式文字折成标准的 messageId + content 块；缺字段的不发", async () => {
    expect(
      await fold({
        sessionUpdate: "agent_message_chunk",
        message_id: "m1",
        content: { type: "text", text: "一句" },
      }),
    ).toEqual([
      {
        sessionUpdate: "agent_message_chunk",
        messageId: "m1",
        content: { type: "text", text: "一句" },
      },
    ]);
    expect(
      await fold({
        sessionUpdate: "agent_thought_chunk",
        message_id: "m1",
        content: { type: "text", text: "想" },
      }),
    ).toEqual([
      {
        sessionUpdate: "agent_thought_chunk",
        messageId: "m1",
        content: { type: "text", text: "想" },
      },
    ]);
    expect(
      await fold({
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "缺 id" },
      }),
    ).toEqual([]);
  });

  it("不是用户自己发的 user 消息折成 agent_message（角色不对但一定显示）；用户自己的仍是 user_message", async () => {
    expect(
      await fold({
        sessionUpdate: "user_message",
        message: message({ source: { kind: "agent", label: "另一个会话" }, content: "来信" }),
      }),
    ).toEqual([
      {
        sessionUpdate: "agent_message",
        messageId: "m1",
        content: [{ type: "text", text: "来信" }],
      },
    ]);

    expect(
      await fold({
        sessionUpdate: "user_message",
        message: message({ source: { kind: "user" }, content: "我问" }),
      }),
    ).toEqual([
      { sessionUpdate: "user_message", messageId: "m1", content: [{ type: "text", text: "我问" }] },
    ]);
  });

  it("异步结果：先报终态与移除快照，再以 agent_message 把结果正文摆出来", async () => {
    terminals.tasks("s1", [{ task_id: "async_exec-2", command: "pnpm test" }]);
    const updates = (await fold({ sessionUpdate: "user_message", message: resultMessage() })) ?? [];
    expect(updates.map((one) => one.sessionUpdate)).toEqual([
      "terminal_update",
      "state_update",
      "agent_message",
    ]);
    expect(updates[0]).toMatchObject({
      terminalId: "async_exec-2",
      command: "pnpm test",
      exitStatus: { exitCode: 0 },
    });
    expect(updates[1]).toMatchObject({ state: "idle", background: [] });
    const shown = updates[2] as { content?: unknown };
    expect(JSON.stringify(shown.content)).toContain("async_exec-2");
  });

  it("state_update 每一份快照都带当前 background；pending 折成 running", async () => {
    terminals.noteForeground("s1", "running");
    expect(await fold({ sessionUpdate: "state_update", state: "working" })).toEqual([
      { sessionUpdate: "state_update", state: "running", background: [] },
    ]);
    expect(await fold({ sessionUpdate: "state_update", state: "pending" })).toEqual([
      { sessionUpdate: "state_update", state: "running", background: [] },
    ]);
  });

  it("_async_tasks 折成后台终端；私有帧（inbox / paused / form / handoff / request_open / message_removed）一概不发", async () => {
    const updates =
      (await fold({
        sessionUpdate: "_async_tasks",
        tasks: [{ task_id: "async_exec-9", command: "npm run dev" }],
      })) ?? [];
    expect(updates).toEqual([
      { sessionUpdate: "terminal_update", terminalId: "async_exec-9", command: "npm run dev" },
      {
        sessionUpdate: "state_update",
        state: "running",
        background: [{ type: "terminal", terminalId: "async_exec-9" }],
      },
    ]);

    for (const sessionUpdate of [
      "_inbox",
      "_paused",
      "_form",
      "_handoff",
      "_request_open",
      "_message_removed",
    ]) {
      expect(await fold({ sessionUpdate }), sessionUpdate).toEqual([]);
    }
  });

  it("工具消息只出 tool_call_update，不再重复成一条助手消息", async () => {
    expect(
      await fold({
        sessionUpdate: "agent_message",
        message: {
          id: "m2",
          role: "tool",
          tool_call_id: "call-1",
          name: "async_exec",
          status: "completed",
          content: '{"started":true}',
        },
      }),
    ).toEqual([
      {
        sessionUpdate: "tool_call_update",
        toolCallId: "call-1",
        name: "async_exec",
        status: "completed",
        content: [{ type: "content", content: { type: "text", text: '{"started":true}' } }],
      },
    ]);
  });
});
