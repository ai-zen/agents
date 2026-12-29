import { AgentNS, Message } from "@ai-zen/agents-core";
import type { ChatRequest } from "@ai-zen/agents-core";
import { describe, expect, it } from "vitest";

import type { Fetch } from "../../app/ports.js";
import { ChatCompletionsModel } from "./ChatCompletionsModel.js";
import type { EndpointModelOptions } from "./EndpointModel.js";
import { MessagesModel } from "./MessagesModel.js";
import { ResponsesModel } from "./ResponsesModel.js";

const OPTIONS: EndpointModelOptions = {
  id: "test-model",
  wireName: "test-model",
  declaration: { input: ["text"], tools: true },
  base_url: "http://127.0.0.1:1/v1",
  api_key: "tool-results-test",
};

const CALLS: AgentNS.ToolCall[] = [
  { index: 0, id: "call-ok", type: "function", function: { name: "exec", arguments: "{}" } },
  { index: 1, id: "call-abort", type: "function", function: { name: "exec", arguments: "{}" } },
  { index: 2, id: "call-err", type: "function", function: { name: "exec", arguments: "{}" } },
];

const MESSAGES: AgentNS.Message[] = [
  Message.User("跑三把工具"),
  new Message({
    role: AgentNS.Role.Assistant,
    content: "好",
    status: AgentNS.MessageStatus.Completed,
    tool_calls: CALLS,
  }),
  new Message({
    role: AgentNS.Role.Tool,
    tool_call_id: "call-ok",
    name: "exec",
    content: "好了",
    status: AgentNS.MessageStatus.Completed,
  }),
  new Message({
    role: AgentNS.Role.Tool,
    tool_call_id: "call-abort",
    name: "exec",
    content: "the user interrupted the session",
    status: AgentNS.MessageStatus.Aborted,
  }),
  new Message({
    role: AgentNS.Role.Tool,
    tool_call_id: "call-err",
    name: "exec",
    content: "tool exec failed: 炸了",
    status: AgentNS.MessageStatus.Error,
  }),
];

function requestOf(): ChatRequest {
  return { params: {}, messages: MESSAGES, tools: [] };
}

function sse(events: readonly unknown[]): string {
  return events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");
}

type Face = typeof MessagesModel | typeof ChatCompletionsModel | typeof ResponsesModel;

async function bodyOf(face: Face, body: string): Promise<Record<string, unknown>> {
  const sent: unknown[] = [];
  const fetch: Fetch = async (_input, init) => {
    sent.push(JSON.parse(String(init?.body)));
    return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
  };
  const model = new face({ ...OPTIONS, fetch });
  for await (const delta of model.run(requestOf(), {})) void delta;
  return sent[0] as Record<string, unknown>;
}

const FINISHED = "data: [DONE]\n\n";

describe("工具结果的结局在请求体里怎么落", () => {
  it("messages 面：completed 不带 is_error，aborted / error 都带 is_error", async () => {
    const body = await bodyOf(
      MessagesModel,
      sse([
        { type: "message_start", message: { usage: { input_tokens: 1, output_tokens: 0 } } },
        { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } },
      ]),
    );

    const messages = body["messages"] as { role: string; content: unknown }[];
    const results = messages.flatMap((message) =>
      Array.isArray(message.content)
        ? (message.content as Record<string, unknown>[]).filter(
            (block) => block["type"] === "tool_result",
          )
        : [],
    );

    expect(results).toEqual([
      { type: "tool_result", tool_use_id: "call-ok", content: "好了" },
      {
        type: "tool_result",
        tool_use_id: "call-abort",
        content: "the user interrupted the session",
        is_error: true,
      },
      {
        type: "tool_result",
        tool_use_id: "call-err",
        content: "tool exec failed: 炸了",
        is_error: true,
      },
    ]);
  });

  it("chat 面：三档都是 role tool 的正文，结局只能从正文里读出来", async () => {
    const body = await bodyOf(
      ChatCompletionsModel,
      sse([{ choices: [{ delta: {}, finish_reason: "stop" }] }]) + FINISHED,
    );

    const messages = body["messages"] as { role: string; content?: unknown }[];
    expect(messages.map((message) => `${message.role}:${String(message.content)}`)).toEqual([
      "user:跑三把工具",
      "assistant:好",
      "tool:好了",
      "tool:the user interrupted the session",
      "tool:tool exec failed: 炸了",
    ]);
  });

  it("responses 面：三档都是 function_call_output 的 output", async () => {
    const body = await bodyOf(
      ResponsesModel,
      sse([{ type: "response.completed", response: { status: "completed" } }]),
    );

    const items = body["input"] as Record<string, unknown>[];
    expect(
      items
        .filter((item) => item["type"] === "function_call_output")
        .map((item) => `${String(item["call_id"])}:${String(item["output"])}`),
    ).toEqual(["call-ok:好了", "call-abort:the user interrupted the session", "call-err:tool exec failed: 炸了"]);
  });
});
