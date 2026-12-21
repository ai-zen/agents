import { RequestError } from "@agentclientprotocol/sdk/experimental/v2";
import { describe, expect, it } from "vitest";

import { stderrLog } from "../../app/ports.js";
import { passThrough } from "../../modules/translator/index.js";
import type { AssetBytesOf } from "./dialect.js";
import { HeldFrames, replayCompleteFrame, replayCursorOf, replayUpdatesOf } from "./replay.js";

const bytesOf: AssetBytesOf = async (assetId) =>
  assetId === "asset-7" ? { mime: "image/png", base64: "iVBORw0KGgo=" } : undefined;

function rejected(replayFrom: unknown): RequestError {
  try {
    replayCursorOf(replayFrom);
  } catch (cause) {
    expect(cause).toBeInstanceOf(RequestError);
    expect((cause as RequestError).code).toBe(-32602);
    return cause as RequestError;
  }
  throw new Error(`replayFrom=${JSON.stringify(replayFrom)} 本该被拒，却收下了`);
}

describe("replayFrom 那一格", () => {
  it("不给与给 null 都是不重放", () => {
    expect(replayCursorOf(undefined)).toBeUndefined();
    expect(replayCursorOf(null)).toBeUndefined();
  });

  it("只认 { type: start } 那一个游标", () => {
    expect(replayCursorOf({ type: "start" })).toBe("start");
  });

  it("别的游标记不出「从哪儿起」：拒 -32602，句子里点得出那一个", () => {
    const custom = rejected({ type: "_cursor-3" });
    expect(custom.message).toContain("_cursor-3");

    for (const other of [{}, { type: 42 }, "start", 7, [], { type: "end" }]) {
      rejected(other);
    }
  });
});

describe("历史那几条消息折成重放的几片", () => {
  const fold = (messages: readonly unknown[]) =>
    replayUpdatesOf(messages, bytesOf, passThrough, stderrLog);

  it("user 的那一条折成 user_message，其余折成 agent_message，两样都带那个 messageId", async () => {
    const updates = await fold([
      { id: "m1", role: "user", content: "问一句" },
      { id: "m2", role: "assistant", content: "答一句" },
    ]);

    expect(updates).toEqual([
      {
        sessionUpdate: "user_message",
        messageId: "m1",
        content: [{ type: "text", text: "问一句" }],
      },
      {
        sessionUpdate: "agent_message",
        messageId: "m2",
        content: [{ type: "text", text: "答一句" }],
      },
    ]);
  });

  it("次序就是历史那个次序；hidden 的系统消息也照发（实时流也是那么发的）", async () => {
    const updates = await fold([
      { id: "s0", role: "system", hidden: true, content: "cwd 是 /tmp" },
      { id: "m1", role: "user", content: "问" },
    ]);
    expect(updates.map((one) => (one as { messageId?: string }).messageId)).toEqual(["s0", "m1"]);
    expect(updates[0]?.sessionUpdate).toBe("agent_message");
  });

  it("带工具调用的那一条：消息在前，那一次调用的 pending 在后", async () => {
    const updates = await fold([
      {
        id: "m1",
        role: "assistant",
        content: "我读一下",
        tool_calls: [{ id: "call-1", function: { name: "read_file", arguments: "{" } }],
      },
    ]);
    expect(updates.map((one) => one.sessionUpdate)).toEqual(["agent_message", "tool_call_update"]);
    expect(updates[1]).toEqual({
      sessionUpdate: "tool_call_update",
      toolCallId: "call-1",
      name: "read_file",
      status: "pending",
    });
  });

  it("已经收尾的那一次调用：重放里照旧出收尾那一档，正文跟着它（对端那边是空的）", async () => {
    const updates = await fold([
      {
        id: "m2",
        role: "tool",
        tool_call_id: "call-1",
        name: "read_file",
        status: "completed",
        content: "读出来的是这些",
      },
    ]);
    expect(updates.map((one) => one.sessionUpdate)).toEqual(["agent_message", "tool_call_update"]);
    expect(updates[1]).toMatchObject({ toolCallId: "call-1", status: "completed" });
    expect((updates[1] as { content?: unknown }).content).toEqual([
      { type: "content", content: { type: "text", text: "读出来的是这些" } },
    ]);
  });

  it("正文里的图照实时流那一份折算走（折成真正的 ImageContent）", async () => {
    const updates = await fold([
      { id: "m1", role: "user", content: [{ type: "image", assetId: "asset-7" }] },
    ]);
    expect(updates).toEqual([
      {
        sessionUpdate: "user_message",
        messageId: "m1",
        content: [
          {
            type: "image",
            data: "iVBORw0KGgo=",
            mimeType: "image/png",
            _meta: { assetId: "asset-7" },
          },
        ],
      },
    ]);
  });

  it("形状不对的那一条跳过，不把整条 resume 弄挂", async () => {
    const updates = await fold([null, "一行字", { id: "m1", role: "user", content: "问" }]);
    expect(updates).toHaveLength(1);
  });
});

describe("replay_complete 那一片", () => {
  it("就是那一个变体加这一段会话的 id", () => {
    expect(replayCompleteFrame("s1")).toEqual({
      sessionId: "s1",
      update: { sessionUpdate: "replay_complete" },
    });
  });
});

describe("重放期间扣住的实时片", () => {
  it("扣着的时候收下，放行时按原来的次序交回去，之后不再扣", () => {
    const held = new HeldFrames();
    held.hold("s1");
    expect(held.take("s1", { n: 1 })).toBe(true);
    expect(held.take("s1", { n: 2 })).toBe(true);
    expect(held.release("s1")).toEqual([{ n: 1 }, { n: 2 }]);

    expect(held.take("s1", { n: 3 })).toBe(false);
  });

  it("没在扣的会话照旧直通，另一段扣着也轮不到它", () => {
    const held = new HeldFrames();
    expect(held.take("s1", {})).toBe(false);
    held.hold("s1");
    expect(held.take("s2", {})).toBe(false);
  });

  it("这一条连接关了：扣着的一起没（连接不在了，它们也没有去处）", () => {
    const held = new HeldFrames();
    held.hold("s1");
    held.take("s1", {});
    held.clear();
    expect(held.release("s1")).toEqual([]);
  });
});
