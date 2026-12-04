/**
 * 出网那一份的字节形状 —— 前缀缓存靠它稳定，所以这里按逐字节钉。
 *
 * 三件事：内容段的字段白名单（认不出的键剥掉）、chat 面的消息骨架、推理那两半的归属
 * （明文随消息走、凭证只回传给产出它的那个模型）。
 */

import { describe, expect, it } from "vitest";

import { AgentNS, Message } from "@ai-zen/agents-core";
import { formatContent, formatContentSection } from "./formatContent.js";
import { DeepSeekChatCompletionsModel } from "./dialects.js";

/** 段上的本地扩展与厂商多塞的键（都是认不出的字段） */
type LooseSection = AgentNS.MessageContentSection & Record<string, unknown>;

/** 一个不连网络的 chat 面模型（只用来调 `formatBody`） */
function model(id = "m"): DeepSeekChatCompletionsModel {
  return new DeepSeekChatCompletionsModel({
    id,
    wireName: "wire-name",
    declaration: { input: ["text", "image"], tools: true },
    client: {} as never,
  });
}

/** `formatBody` 是受保护的：用例通过一个只读外壳拿到它交出的那一份 */
function bodyOf(instance: DeepSeekChatCompletionsModel, messages: AgentNS.Message[]) {
  return (
    instance as unknown as {
      formatBody: (request: {
        params: Record<string, unknown>;
        messages: AgentNS.Message[];
        tools: [];
      }) => unknown;
    }
  ).formatBody({ params: {}, messages, tools: [] }) as Record<string, unknown> & {
    messages: unknown[];
  };
}

describe("formatContentSection", () => {
  it("text 段只留 index / type / text", () => {
    const section: LooseSection = {
      index: 1,
      type: "text",
      text: "你好",
      __asset_id: "a1",
      cache_control: { type: "ephemeral" },
    };

    expect(formatContentSection(section)).toEqual({ index: 1, type: "text", text: "你好" });
  });

  it("image_url 段的内层只留 url / detail", () => {
    const section: LooseSection = {
      type: "image_url",
      image_url: { url: "data:image/png;base64,AAA", detail: "low", width: 32 } as never,
      __asset_id: "a2",
    };

    expect(formatContentSection(section)).toEqual({
      type: "image_url",
      image_url: { url: "data:image/png;base64,AAA", detail: "low" },
    });
  });

  it("file 段只留 file_id / file_data / filename", () => {
    expect(
      formatContentSection({ type: "file", file_id: "file-1", extra: 1 } as LooseSection),
    ).toEqual({ type: "file", file_id: "file-1" });
  });

  it("认不出的段只留 type（别的字段一概不出网）", () => {
    const audio = { type: "audio", data: "AAA" } as unknown as AgentNS.MessageContentSection;
    expect(formatContentSection(audio)).toEqual({ type: "audio" });
  });
});

describe("formatContent", () => {
  it("字符串原样返回，数组逐段重建", () => {
    expect(formatContent("纯文本")).toBe("纯文本");
    expect(
      formatContent([{ type: "text", text: "带扩展", __asset_id: "a5" } as LooseSection]),
    ).toEqual([{ type: "text", text: "带扩展" }]);
  });
});

describe("chat 面的消息骨架（逐字节）", () => {
  it("白名单重排：没有 id / createdAt / status / name", () => {
    const body = bodyOf(model(), [
      Message.System("你是 AgentDefinition"),
      Message.User("看看这张"),
      {
        id: "m3",
        createdAt: 1,
        role: AgentNS.Role.Assistant,
        content: "好的",
        reasoning: { text: "想一下" },
        modelId: "m",
        tool_calls: [
          { index: 0, id: "call-1", type: "function", function: { name: "f", arguments: "{}" } },
        ],
        status: AgentNS.MessageStatus.Completed,
      },
      {
        id: "m4",
        createdAt: 1,
        role: AgentNS.Role.Tool,
        tool_call_id: "call-1",
        name: "f",
        content: "结果",
        status: AgentNS.MessageStatus.Completed,
      },
    ]);

    expect(JSON.stringify(body.messages)).toBe(
      '[{"role":"system","content":"你是 AgentDefinition"},' +
        '{"role":"user","content":"看看这张"},' +
        '{"role":"assistant","content":"好的","tool_calls":[' +
        '{"index":0,"id":"call-1","type":"function","function":{"name":"f","arguments":"{}"}}],' +
        '"reasoning_content":"想一下"},' +
        '{"role":"tool","content":"结果","tool_call_id":"call-1"}]',
    );
  });

  it("工具结果里的媒体提到下一条 user 消息（这一面的工具消息只收文本段）", () => {
    const body = bodyOf(model(), [
      Message.User("截个图"),
      {
        id: "a1",
        createdAt: 1,
        role: AgentNS.Role.Assistant,
        content: "",
        tool_calls: [
          { index: 0, id: "call-1", type: "function", function: { name: "shot", arguments: "{}" } },
        ],
        status: AgentNS.MessageStatus.Completed,
      },
      {
        id: "t1",
        createdAt: 1,
        role: AgentNS.Role.Tool,
        tool_call_id: "call-1",
        content: [
          { type: "text", text: "截图如下" },
          { type: "image_url", image_url: { url: "data:image/png;base64,AAA" } },
        ],
      } as AgentNS.Message,
    ]);

    expect(body.messages).toEqual([
      { role: "user", content: "截个图" },
      {
        role: "assistant",
        content: "",
        function_call: undefined,
        tool_calls: [
          { index: 0, id: "call-1", type: "function", function: { name: "shot", arguments: "{}" } },
        ],
        tool_call_id: undefined,
        reasoning_content: undefined,
        reasoning_details: undefined,
      },
      { role: "tool", content: "截图如下", tool_call_id: "call-1" },
      {
        role: "user",
        content: [
          { type: "text", text: "[call-1 的输出]" },
          { type: "image_url", image_url: { url: "data:image/png;base64,AAA" } },
        ],
      },
    ]);
  });

  it("凭证只回传给产出它的那个模型", () => {
    const receipt = { format: "openai-responses-v1", id: "rs_1", data: "gAAAA" };

    const own = bodyOf(model("m"), [
      {
        id: "a1",
        createdAt: 1,
        role: AgentNS.Role.Assistant,
        content: "答",
        reasoning: { receipts: [receipt] },
        modelId: "m",
      } as AgentNS.Message,
    ]);
    const foreign = bodyOf(model("m"), [
      {
        id: "a2",
        createdAt: 1,
        role: AgentNS.Role.Assistant,
        content: "答",
        reasoning: { receipts: [receipt] },
        modelId: "别的模型",
      } as AgentNS.Message,
    ]);

    expect((own.messages[0] as { reasoning_details?: unknown }).reasoning_details).toEqual([
      receipt,
    ]);
    expect(
      (foreign.messages[0] as { reasoning_details?: unknown }).reasoning_details,
    ).toBeUndefined();
  });
});
