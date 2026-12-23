import { describe, expect, it } from "vitest";

import { Agent } from "./Agent.js";
import { AgentError } from "./AgentError.js";
import { AgentNS } from "./AgentNS.js";
import { Message } from "./Message.js";
import type { ChatRequest } from "./Model.js";
import { fromOpenAI, type OpenAIClient } from "./OpenAI.js";

function clientOf(
  chunks: unknown[],
): { client: OpenAIClient; bodies: Record<string, unknown>[]; signals: (AbortSignal | undefined)[] } {
  const bodies: Record<string, unknown>[] = [];
  const signals: (AbortSignal | undefined)[] = [];
  const client: OpenAIClient = {
    chat: {
      completions: {
        create: async (body, options) => {
          bodies.push(body);
          signals.push(options?.signal);
          return (async function* () {
            for (const chunk of chunks) yield chunk;
          })();
        },
      },
    },
  };
  return { client, bodies, signals };
}

const request = (overrides: Partial<ChatRequest> = {}): ChatRequest => ({
  params: {},
  messages: [new Message({ role: AgentNS.Role.System, content: "be brief" })],
  tools: [],
  ...overrides,
});

describe("fromOpenAI：把 OpenAI 客户端包成 Model", () => {
  it("请求体：模型名、流式、用户消息与参数", async () => {
    const { client, bodies } = clientOf([]);
    const model = fromOpenAI(client, { model: "gpt-4.1-mini" });

    expect(model.id).toBe("gpt-4.1-mini");
    expect(model.declaration).toEqual({ input: ["text"], tools: true });

    for await (const _ of model.run(
      request({
        params: { maxOutputTokens: 64, temperature: 0.2, stop: ["bye"], reasoningLevel: "low" },
        messages: [
          new Message({ role: AgentNS.Role.System, content: "be brief" }),
          new Message({ role: AgentNS.Role.User, content: "hi" }),
          new Message({
            role: AgentNS.Role.Assistant,
            content: "",
            tool_calls: [{ id: "c1", type: "function", function: { name: "read", arguments: "{}" } }],
          }),
          new Message({ role: AgentNS.Role.Tool, content: "ok", tool_call_id: "c1" }),
        ],
        tools: [
          {
            type: "function",
            function: { name: "read", description: "read a file", parameters: { type: "object" } },
          },
        ],
      }),
    )) {
    }

    expect(bodies[0]).toMatchObject({
      model: "gpt-4.1-mini",
      stream: true,
      stream_options: { include_usage: true },
      max_tokens: 64,
      temperature: 0.2,
      stop: ["bye"],
      reasoning_effort: "low",
      tools: [
        {
          type: "function",
          function: { name: "read", description: "read a file", parameters: { type: "object" } },
        },
      ],
    });
    expect(bodies[0]!.messages).toEqual([
      { role: "system", content: "be brief" },
      { role: "user", content: "hi" },
      {
        role: "assistant",
        content: "",
        tool_calls: [{ id: "c1", type: "function", function: { name: "read", arguments: "{}" } }],
      },
      { role: "tool", content: "ok", tool_call_id: "c1" },
    ]);
  });

  it("关闭思考时不发 reasoning_effort", async () => {
    const { client, bodies } = clientOf([]);
    const model = fromOpenAI(client, { model: "m", id: "local-name" });

    for await (const _ of model.run(request({ params: { reasoningLevel: "off" } }))) {
    }

    expect(model.id).toBe("local-name");
    expect(bodies[0]).not.toHaveProperty("reasoning_effort");
  });

  it("流：正文、工具调用、思考、收尾原因与用量", async () => {
    const { client, signals } = clientOf([
      { choices: [{ delta: { role: "assistant" } }] },
      { choices: [{ delta: { content: "he", reasoning_content: "think" } }] },
      { choices: [{ delta: { content: "llo" } }] },
      {
        choices: [
          {
            delta: {
              tool_calls: [
                { index: 0, id: "c1", type: "function", function: { name: "read", arguments: '{"pa' } },
              ],
            },
          },
        ],
      },
      { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
      {
        choices: [],
        usage: { prompt_tokens: 3, completion_tokens: 5, total_tokens: 8 },
      },
    ]);
    const model = fromOpenAI(client, { model: "m" });
    const controller = new AbortController();

    const deltas: AgentNS.Delta[] = [];
    for await (const delta of model.run(request(), { signal: controller.signal })) deltas.push(delta);

    expect(signals[0]).toBe(controller.signal);
    expect(deltas).toEqual([
      { role: AgentNS.Role.Assistant },
      { content: "he", reasoning: { text: "think" } },
      { content: "llo" },
      { tool_calls: [{ index: 0, id: "c1", type: "function", function: { name: "read", arguments: '{"pa' } }] },
      { finish_reason: AgentNS.FinishReason.ToolCalls },
      { usage: { prompt_tokens: 3, completion_tokens: 5, total_tokens: 8 } },
    ]);
  });

  it("图片块：image_url 原样带上，asset 图片明确报错", async () => {
    const { client, bodies } = clientOf([]);
    const model = fromOpenAI(client, { model: "m" });

    for await (const _ of model.run(
      request({
        messages: [
          new Message({
            role: AgentNS.Role.User,
            content: [{ type: "image_url", image_url: { url: "https://example.com/a.png" } }],
          }),
        ],
      }),
    )) {
    }
    expect(bodies[0]!.messages).toEqual([
      {
        role: "user",
        content: [{ type: "image_url", image_url: { url: "https://example.com/a.png" } }],
      },
    ]);

    const failing = fromOpenAI(client, { model: "m" });
    await expect(async () => {
      for await (const _ of failing.run(
        request({
          messages: [
            new Message({
              role: AgentNS.Role.User,
              content: [{ type: "image", assetId: "a1", mimeType: "image/png" }],
            }),
          ],
        }),
      )) {
      }
    }).rejects.toMatchObject({ code: "asset-unsupported" });
  });

  it("不认识的 finish_reason 报 stream-failed", async () => {
    const { client } = clientOf([{ choices: [{ delta: {}, finish_reason: "weird" }] }]);
    const model = fromOpenAI(client, { model: "m" });

    await expect(async () => {
      for await (const _ of model.run(request())) {
      }
    }).rejects.toBeInstanceOf(AgentError);
  });

  it("交给一次性 Agent 就能跑完一轮", async () => {
    const { client } = clientOf([
      { choices: [{ delta: { content: "po" } }] },
      { choices: [{ delta: { content: "ng" }, finish_reason: "stop" }] },
    ]);
    const agent = new Agent({
      model: fromOpenAI(client, { model: "m" }),
      messages: [Message.System("answer in one word")],
      lifetime: "one-shot",
    });

    const messages = await agent.runOnce("ping");

    expect(messages.at(-1)?.content).toBe("pong");
  });
});
