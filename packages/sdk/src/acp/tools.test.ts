/**
 * 工具调用那几片：状态四档的映射、一帧出多片的次序、同一 `toolCallId` 不许倒退。
 *
 * 为什么这三件得钉住（`TRD.md` §13 的「人会做错、且错了没人发现」）：
 * - 状态映射错一档，对端那张卡片就永远停在「正在跑」或者先画成「完成」；这一侧一句日志都不打；
 * - `tool_call_update` 是 patch 语义的 upsert，整条消息会被反复 upsert —— 重放一次 `pending` 就把
 *   已经跑完的调用退回未完成，而协议原话就写着 Agents do not move a tool call back to `pending`；
 * - 一帧出的几片换个次序，对端先拿到调用卡片、后拿到它挂在哪条消息上。
 */
import type { AgentNS } from "@ai-zen/agents-core";
import { describe, expect, it } from "vitest";

import { acpContentOf, acpFrameUpdatesOf, type AssetBytesOf } from "./dialect.js";
import { acpToolCallUpdatesOf, ToolCallStates, type AcpToolCallUpdate } from "./tools.js";

/** 假的那一格 `asset.get`：这几条用例手上只有一份字节（工具结果里那张图走的就是它） */
const bytesOf: AssetBytesOf = async (assetId) =>
  assetId === "asset-7" ? { mime: "image/png", base64: "iVBORw0KGgo=" } : undefined;

/** 工具结果那段正文怎么折：与消息正文同一条路（图会折成真正的 `ImageContent`） */
const blocksOf = (message: AgentNS.Message) => acpContentOf(message, bytesOf);

/** 一条 assistant 消息：它请求了这几个调用（`tool_calls` 的 `raw` 由用例逐格给） */
function requested(toolCalls: unknown[]): Record<string, unknown> {
  return {
    sessionUpdate: "agent_message",
    message: { id: "m1", role: "assistant", tool_calls: toolCalls },
  };
}

/** 一条 `role: "tool"` 的消息：某一次调用的回话 */
function answered(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    sessionUpdate: "agent_message",
    message: {
      id: "m2",
      role: "tool",
      tool_call_id: "call-1",
      name: "read_file",
      status: "pending",
      content: "读出来的是这些",
      ...overrides,
    },
  };
}

/** 折出来的那几片里只要 `tool_call_update` 那几片 */
async function callsOf(update: unknown): Promise<AcpToolCallUpdate[]> {
  return await acpToolCallUpdatesOf(update, blocksOf);
}

describe("一条整消息折出来的工具调用", () => {
  it("assistant 上出现 tool_calls：每一调用一片 pending，id 与名字都是内核那两格", async () => {
    const folded = await callsOf(
      requested([
        { id: "call-1", type: "function", function: { name: "read_file", arguments: '{"pa' } },
        { id: "call-2", type: "function", function: { name: "write_file", arguments: "{}" } },
      ]),
    );

    expect(folded).toEqual([
      {
        sessionUpdate: "tool_call_update",
        toolCallId: "call-1",
        name: "read_file",
        status: "pending",
      },
      {
        sessionUpdate: "tool_call_update",
        toolCallId: "call-2",
        name: "write_file",
        status: "pending",
      },
    ]);
    // 只发这几格：`title` / `kind` / `locations` / `rawInput` 一格都不该冒出来
    for (const call of folded) {
      expect(Object.keys(call).sort()).toEqual(["name", "sessionUpdate", "status", "toolCallId"]);
    }
  });

  it("没有可用的 id 的那一项不折（toolCallId 编不出来）", async () => {
    const folded = await callsOf(
      requested([
        { function: { name: "read_file" } },
        { id: "", function: { name: "read_file" } },
        { id: "call-3", function: { name: "read_file" } },
      ]),
    );
    expect(folded.map((one) => one.toolCallId)).toEqual(["call-3"]);
  });

  it("role: tool 那条消息刚建出来（status pending）：那一次调用是 in_progress，不带正文", async () => {
    const folded = await callsOf(answered());
    expect(folded).toEqual([
      {
        sessionUpdate: "tool_call_update",
        toolCallId: "call-1",
        name: "read_file",
        status: "in_progress",
      },
    ]);
    expect(folded[0]?.content).toBeUndefined();
  });

  it("收尾三档各折一档，并且那一档才带正文", async () => {
    const cases: [string, string][] = [
      ["completed", "completed"],
      ["error", "failed"],
      ["abort", "cancelled"],
    ];
    for (const [status, expected] of cases) {
      const folded = await callsOf(answered({ status }));
      expect(folded[0]?.status, `status=${status}`).toBe(expected);
      expect(folded[0]?.content, `status=${status}`).toEqual([
        { type: "content", content: { type: "text", text: "读出来的是这些" } },
      ]);
    }
  });

  it("工具交回的是一组内容块时照那条 async 折算走：图会变成真正的 ImageContent", async () => {
    const folded = await callsOf(
      answered({
        status: "completed",
        content: [
          { type: "text", text: "先看图" },
          { type: "image", assetId: "asset-7" },
        ],
      }),
    );
    expect(folded[0]?.content).toEqual([
      { type: "content", content: { type: "text", text: "先看图" } },
      {
        type: "content",
        content: {
          type: "image",
          data: "iVBORw0KGgo=",
          mimeType: "image/png",
          _meta: { assetId: "asset-7" },
        },
      },
    ]);
  });

  it("正文里一个字都没有的收尾：状态照发，content 那一格不带", async () => {
    const folded = await callsOf(answered({ status: "completed", content: undefined }));
    expect(folded).toEqual([
      {
        sessionUpdate: "tool_call_update",
        toolCallId: "call-1",
        name: "read_file",
        status: "completed",
      },
    ]);
  });

  it("别的变体一片都不折：子代理那一片、正文片段、坏帧", async () => {
    // 子代理那几片里的消息属于那次委派的分栏，不进主列表
    const subAgent = {
      sessionUpdate: "_subagent",
      toolCallId: "call-9",
      done: false,
      message: {
        id: "s1",
        role: "assistant",
        tool_calls: [{ id: "call-9", function: { name: "x" } }],
      },
    };
    const others: unknown[] = [
      subAgent,
      { sessionUpdate: "agent_message_chunk", messageId: "m1", text: "嗯" },
      { sessionUpdate: "state_update", state: "running" },
      { sessionUpdate: "agent_message" },
      { sessionUpdate: "agent_message", message: null },
      { sessionUpdate: "agent_message", message: { id: "m3", role: "user", content: "问" } },
      null,
      "一行字",
    ];
    for (const update of others) {
      expect(await callsOf(update), JSON.stringify(update)).toEqual([]);
    }
  });
});

describe("状态不许倒退（同一会话、同一 toolCallId）", () => {
  it("pending → in_progress → completed 每一档都发", () => {
    const states = new ToolCallStates();
    expect(states.advance("s1", "call-1", "pending")).toBe(true);
    expect(states.advance("s1", "call-1", "in_progress")).toBe(true);
    expect(states.advance("s1", "call-1", "completed")).toBe(true);
  });

  it("同一档重放不发（整条消息被反复 upsert 就是这个形状）", () => {
    const states = new ToolCallStates();
    expect(states.advance("s1", "call-1", "pending")).toBe(true);
    expect(states.advance("s1", "call-1", "pending")).toBe(false);
    expect(states.advance("s1", "call-1", "in_progress")).toBe(true);
    expect(states.advance("s1", "call-1", "in_progress")).toBe(false);
    expect(states.advance("s1", "call-1", "completed")).toBe(true);
    expect(states.advance("s1", "call-1", "completed")).toBe(false);
  });

  it("已经前进过的不许退回 pending，也不许再换成另一个收尾档", () => {
    const states = new ToolCallStates();
    states.advance("s1", "call-1", "in_progress");
    expect(states.advance("s1", "call-1", "pending")).toBe(false);
    states.advance("s1", "call-1", "completed");
    expect(states.advance("s1", "call-1", "pending")).toBe(false);
    expect(states.advance("s1", "call-1", "in_progress")).toBe(false);
    expect(states.advance("s1", "call-1", "failed")).toBe(false);
    expect(states.advance("s1", "call-1", "cancelled")).toBe(false);
  });

  it("另一段会话上的同一个 id 是另一笔账，几个调用之间也互不相干", () => {
    const states = new ToolCallStates();
    states.advance("s1", "call-1", "completed");
    expect(states.advance("s2", "call-1", "pending")).toBe(true);
    expect(states.advance("s1", "call-2", "pending")).toBe(true);
  });

  it("这一段收场忘掉之后，同一调用再出现就从头发（那一段的账不留给下一条流）", () => {
    const states = new ToolCallStates();
    states.advance("s1", "call-1", "completed");
    states.forget("s1");
    expect(states.advance("s1", "call-1", "pending")).toBe(true);
  });
});

describe("一帧折出来是几片、什么次序", () => {
  /** 折出来那几片；`undefined`（这一帧不折）当成空数组，好逐片断言 */
  const fold = async (update: unknown) => (await acpFrameUpdatesOf(update, bytesOf)) ?? [];

  it("带工具调用的整消息：消息那一片在前，工具调用那几片在后、按 tool_calls 的次序", async () => {
    const folded = await fold(
      requested([
        { id: "call-1", function: { name: "read_file" } },
        { id: "call-2", function: { name: "write_file" } },
      ]),
    );

    expect(folded.map((one) => one.sessionUpdate)).toEqual([
      "agent_message",
      "tool_call_update",
      "tool_call_update",
    ]);
    expect(folded.map((one) => (one as { toolCallId?: string }).toolCallId)).toEqual([
      undefined,
      "call-1",
      "call-2",
    ]);
  });

  it("工具消息那一帧：先是那条消息，再是它那一次调用的状态", async () => {
    const folded = await fold(answered({ status: "completed" }));
    expect(folded.map((one) => one.sessionUpdate)).toEqual(["agent_message", "tool_call_update"]);
    expect((folded[1] as AcpToolCallUpdate).status).toBe("completed");
  });

  it("状态那一片、与一片都不折的那几片", async () => {
    expect(
      (await fold({ sessionUpdate: "state_update", state: "pending" })).map(
        (one) => one.sessionUpdate,
      ),
    ).toEqual(["state_update"]);

    // 一大半是「这一帧不折」（`acpFrameUpdatesOf` 交回 `undefined`，调用方原样转出去）；
    // 那一片认不出的 `_notice`（没有 `notice` 那一格）也是不折 —— 折得出来的那两片见 `dialect.test.ts`
    const untouched: unknown[] = [
      { sessionUpdate: "agent_message_chunk", messageId: "m1", text: "嗯" },
      { sessionUpdate: "_notice", code: "x", message: "y" },
      { sessionUpdate: "state_update", state: "running" },
    ];
    for (const update of untouched) {
      expect(await acpFrameUpdatesOf(update, bytesOf), JSON.stringify(update)).toBeUndefined();
    }
  });
});
