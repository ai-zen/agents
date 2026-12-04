/**
 * 首版明确不支持的三样，各自都必须当场报错，不许静默降级。
 *
 * 这三条写在 `dev-docs/TODO.md` 的判据里，这里用用例把它们钉住：哪一天有人「顺手兼容」了，
 * 先在这里红。
 */

import { describe, expect, it } from "vitest";

import { AgentNS } from "@ai-zen/agents-core";

import { OpenAIChatCompletionsModel, OpenAIResponsesModel } from "./dialects.js";

function chat() {
  return new OpenAIChatCompletionsModel({
    id: "m",
    wireName: "m",
    declaration: { input: ["text"], tools: true },
    client: {} as never,
  });
}

function responses() {
  return new OpenAIResponsesModel({
    id: "m",
    wireName: "m",
    declaration: { input: ["text"], tools: true },
    client: {} as never,
  });
}

/** 借一个受保护方法的入口（用例要的正是「还没发请求就被拦下」） */
const body = (model: unknown, tools: unknown[]) =>
  (model as { formatBody: (request: unknown) => unknown }).formatBody({
    params: {},
    messages: [],
    tools,
  });

const functionTool = {
  type: "function",
  function: {
    name: "read",
    description: "读文件",
    parameters: { type: "object", properties: {}, required: [] },
  },
};

describe("freeform 工具：两个族都当场拒", () => {
  it("非 function 类型（Responses 的 custom / freeform 那一类）", () => {
    const tool = { type: "custom", function: { name: "patch", parameters: {} } };

    expect(() => body(chat(), [tool])).toThrow(/只支持 function 工具/);
    expect(() => body(responses(), [tool])).toThrow(/只支持 function 工具/);
  });

  it("没有 JSON Schema 的 parameters", () => {
    const tool = {
      type: "function",
      function: { name: "patch", description: "自由格式", parameters: undefined },
    };

    expect(() => body(chat(), [tool])).toThrow(/freeform 工具这一版不支持/);
    expect(() => body(responses(), [tool])).toThrow(/freeform 工具这一版不支持/);
  });

  it("正常的函数工具照发（这道门不是拦所有人的）", () => {
    const sent = body(chat(), [functionTool]) as { tools?: unknown[] };
    expect(Array.isArray(sent.tools)).toBe(true);
    expect((sent.tools as { function: { strict?: boolean } }[])[0]!.function.strict).toBe(true);
  });
});

describe("pause_turn 与 previous_response_id", () => {
  it("不认识的结束原因抛错，而不是造一个枚举里不存在的值", () => {
    expect(() =>
      (chat() as unknown as { formatFinishReason: (r: string) => unknown }).formatFinishReason(
        "pause_turn",
      ),
    ).toThrow(/不认识的结束原因/);
  });

  it("Responses 面从不发 previous_response_id，也不把状态交给服务端", () => {
    const sent = body(responses(), []) as Record<string, unknown>;

    expect("previous_response_id" in sent).toBe(false);
    expect(sent.store).toBe(false);
    expect(sent.include).toEqual(["reasoning.encrypted_content"]);
  });

  it("结束原因按 status 与 incomplete_details 解，认不出就抛", () => {
    const model = responses() as unknown as {
      formatFinishReason: (response: unknown) => AgentNS.FinishReason;
    };

    expect(model.formatFinishReason({ status: "completed" })).toBe(AgentNS.FinishReason.Stop);
    expect(
      model.formatFinishReason({
        status: "incomplete",
        incomplete_details: { reason: "max_output_tokens" },
      }),
    ).toBe(AgentNS.FinishReason.Length);
    expect(() =>
      model.formatFinishReason({
        status: "incomplete",
        incomplete_details: { reason: "pause_turn" },
      }),
    ).toThrow(/不认识的未完成原因/);
  });
});
