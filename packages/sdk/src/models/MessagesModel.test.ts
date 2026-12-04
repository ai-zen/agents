/**
 * messages 这一族的解码与投影：用一段真实抓到的 SSE 事件序列钉住。
 *
 * 抓的是 opencode-go 网关的 `/messages`（claude），只截了必要的那几个事件。要点三条：
 * 思考块带签名时必须整块作为凭证交回、用量分散在两处（`message_start` 给输入、
 * `message_delta` 给输出）、工具参数是 `input_json_delta` 一片一段。
 */

import { describe, expect, it } from "vitest";

import { AgentNS } from "@ai-zen/agents-core";

import type { ModelEvent } from "@ai-zen/agents-core";
import { MessagesModel } from "./MessagesModel.js";
import { AnthropicMessagesModel } from "./dialects.js";

/** 一个只用来跑 `formatBody` / `formatStream` 的方言实例（不联网） */
function model(): AnthropicMessagesModel {
  return new AnthropicMessagesModel({
    id: "m",
    wireName: "wire-name",
    declaration: { input: ["text", "image"], tools: true, maxOutputTokens: 8192 },
    client: {} as never,
  });
}

/** 借受保护的两个方法：用例要的正是「还没发请求就编好/解好」 */
const asLoose = (instance: MessagesModel) =>
  instance as unknown as {
    formatBody: (request: unknown) => Record<string, unknown>;
    formatStream: (stream: AsyncIterable<unknown>) => AsyncIterable<unknown>;
  };

const events = [
  {
    type: "message_start",
    message: {
      id: "msg_1",
      role: "assistant",
      usage: {
        input_tokens: 27,
        output_tokens: 2,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 12,
      },
    },
  },
  { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } },
  { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "先看题" } },
  {
    type: "content_block_delta",
    index: 0,
    delta: { type: "signature_delta", signature: "SIG-abc" },
  },
  { type: "content_block_stop", index: 0 },
  { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } },
  { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "9.9 更大" } },
  { type: "content_block_stop", index: 1 },
  {
    type: "content_block_start",
    index: 2,
    content_block: { type: "tool_use", id: "toolu_1", name: "shot" },
  },
  {
    type: "content_block_delta",
    index: 2,
    delta: { type: "input_json_delta", partial_json: '{"city"' },
  },
  {
    type: "content_block_delta",
    index: 2,
    delta: { type: "input_json_delta", partial_json: ':"北京"}' },
  },
  { type: "content_block_stop", index: 2 },
  {
    type: "message_delta",
    delta: { stop_reason: "tool_use" },
    usage: { output_tokens: 42, output_tokens_details: { thinking_tokens: 17 } },
  },
  { type: "message_stop" },
];

async function collect(instance: MessagesModel): Promise<ModelEvent[]> {
  const seen: ModelEvent[] = [];
  for await (const event of asLoose(instance).formatStream(
    (async function* () {
      for (const one of events) yield one;
    })(),
  )) {
    seen.push(event as ModelEvent);
  }
  return seen;
}

describe("messages 面：解流", () => {
  it("思考块带签名 → 整块作为凭证交回", async () => {
    const seen = await collect(model());
    const receipts = seen.filter((e) => e.kind === "reasoning" && e.receipts !== undefined);

    expect(receipts).toEqual([
      {
        kind: "reasoning",
        receipts: [{ type: "thinking", thinking: "先看题", signature: "SIG-abc" }],
      },
    ]);
  });

  it("明文思考与正文各走各的，工具参数一片一段", async () => {
    const seen = await collect(model());

    expect(seen.filter((e) => e.kind === "reasoning" && e.text !== undefined)).toEqual([
      { kind: "reasoning", text: "先看题" },
    ]);
    expect(seen.filter((e) => e.kind === "text")).toEqual([{ kind: "text", text: "9.9 更大" }]);
    expect(seen.filter((e) => e.kind === "toolCall").map((e) => e.arguments ?? e.name)).toEqual([
      "shot",
      '{"city"',
      ':"北京"}',
    ]);
  });

  it("用量分散在两处，两处都认；结束原因是 stop_reason", async () => {
    const seen = await collect(model());
    const usage = seen.filter((e) => e.kind === "usage").map((e) => e.usage);

    expect(usage[0]).toEqual({
      prompt_tokens: 27,
      completion_tokens: 2,
      total_tokens: 29,
      cached_tokens: 0,
      cache_write_tokens: 12,
    });
    expect(usage[1]).toEqual({
      prompt_tokens: 0,
      completion_tokens: 42,
      total_tokens: 42,
      reasoning_tokens: 17,
    });
    expect(seen.at(-1)).toEqual({ kind: "finish", reason: AgentNS.FinishReason.ToolCalls });
  });
});

describe("messages 面：编请求", () => {
  it("system 提到顶层，工具结果是 user 消息里的 tool_result 块", () => {
    const body = asLoose(model()).formatBody({
      params: { reasoningLevel: "high" },
      messages: [
        { id: "s", createdAt: 1, role: AgentNS.Role.System, content: "你是一个助手" },
        { id: "u", createdAt: 1, role: AgentNS.Role.User, content: "截图" },
        {
          id: "a",
          createdAt: 1,
          role: AgentNS.Role.Assistant,
          content: "好",
          modelId: "m",
          reasoning: { receipts: [{ type: "thinking", thinking: "想", signature: "SIG" }] },
          tool_calls: [
            {
              index: 0,
              id: "toolu_1",
              type: "function",
              function: { name: "shot", arguments: '{"a":1}' },
            },
          ],
        },
        {
          id: "t",
          createdAt: 1,
          role: AgentNS.Role.Tool,
          tool_call_id: "toolu_1",
          content: "图在下面",
        },
      ],
      tools: [
        {
          type: "function",
          function: {
            name: "shot",
            description: "截图",
            parameters: { type: "object", properties: {}, required: [] },
          },
        },
      ],
    });

    expect(body.system).toBe("你是一个助手");
    expect(body.max_tokens).toBe(8192);
    expect(body.output_config).toEqual({ effort: "high" });
    expect(body.messages).toEqual([
      { role: "user", content: "截图" },
      {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "想", signature: "SIG" },
          { type: "text", text: "好" },
          { type: "tool_use", id: "toolu_1", name: "shot", input: { a: 1 } },
        ],
      },
      {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "图在下面" }],
      },
    ]);
    expect(body.tools).toEqual([
      {
        name: "shot",
        description: "截图",
        input_schema: { type: "object", properties: {}, required: [] },
      },
    ]);
  });

  it("关掉思考写成 disabled；工具结果里的图片走 base64 源", () => {
    const body = asLoose(model()).formatBody({
      params: { reasoningLevel: "off" },
      messages: [
        {
          id: "t",
          createdAt: 1,
          role: AgentNS.Role.Tool,
          tool_call_id: "toolu_1",
          content: [
            { type: "text", text: "图" },
            { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } },
          ],
        },
      ],
      tools: [],
    });

    expect(body.thinking).toEqual({ type: "disabled" });
    expect(body.messages).toEqual([
      {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: "toolu_1",
            content: [
              { type: "text", text: "图" },
              { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } },
            ],
          },
        ],
      },
    ]);
  });
});
