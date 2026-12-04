/**
 * 装配：一行配置 → 一个 `Model` 实例 + 这一次的参数。
 *
 * 四件要钉住的事：族名指向真方言类、声明由事实拼出来、覆盖参数浅合并、缺族名或缺端点当场报错
 * （不猜、不兜底）。
 */

import { describe, expect, it } from "vitest";

import { createModelFromConfig } from "./createModel.js";
import { ChatCompletionsModel } from "../models/ChatCompletionsModel.js";
import { ResponsesModel } from "../models/ResponsesModel.js";
import type { AppConfig, ModelDefinition } from "../types/index.js";

/** 一份两行模型的配置（默认那一行挂在普通端点上） */
function configOf(overrides: Partial<ModelDefinition> = {}): AppConfig {
  return {
    endpoints: [
      { id: "ep", name: "EP", baseUrl: "https://example.test/v1", apiKey: "k" },
      {
        id: "files",
        name: "Files",
        baseUrl: "https://files.test/v1",
        apiKey: "k",
        capabilities: { filesApi: true },
      },
    ],
    models: [
      {
        id: "plain",
        name: "Plain",
        endpointId: "ep",
        modelName: "plain-wire",
        family: "deepseek-chat",
        tokenThresholds: { handoff: 1, guard: 2 },
        contextWindow: 128000,
        maxOutputTokens: 4096,
        vision: true,
        reasoningLevels: ["low", "high"],
        ...overrides,
      },
    ],
    agents: [],
  } as unknown as AppConfig;
}

describe("createModelFromConfig", () => {
  it("族名指向真方言类，模型 id 与发给端点的名字分开", () => {
    const { model, params } = createModelFromConfig(configOf(), "plain");

    expect(model.id).toBe("plain");
    expect(model).toBeInstanceOf(ChatCompletionsModel);
    expect(params).toEqual({});
  });

  it("Responses 面的族给的是 Responses 类", () => {
    const config = configOf({ family: "openai-responses" });
    expect(createModelFromConfig(config, "plain").model).toBeInstanceOf(ResponsesModel);
  });

  it("声明由事实拼出来：窗口、上限、模态、档位", () => {
    const { model } = createModelFromConfig(configOf(), "plain");

    expect(model.declaration.contextWindow).toBe(128000);
    expect(model.declaration.maxOutputTokens).toBe(4096);
    expect(model.declaration.input).toEqual(["text", "image"]);
    expect(model.declaration.tools).toBe(true);
    expect(model.declaration.reasoning).toEqual({ levels: ["low", "high"] });
  });

  it("端点带 Files API 时声明里有 file", () => {
    const config = configOf({ endpointId: "files" });
    expect(createModelFromConfig(config, "plain").model.declaration.input).toContain("file");
  });

  it("没有视觉的模型，声明里没有 image", () => {
    const config = configOf({ vision: false });
    expect(createModelFromConfig(config, "plain").model.declaration.input).toEqual(["text"]);
  });

  it("覆盖参数浅合并进模型默认值", () => {
    const config = configOf({ defaultParams: { reasoningLevel: "low", temperature: 0.2 } });
    const { params } = createModelFromConfig(config, "plain", { reasoningLevel: "high" });

    expect(params).toEqual({ reasoningLevel: "high", temperature: 0.2 });
  });

  it("族名不认识当场报错，并列出可选项", () => {
    const config = configOf({ family: "nope-chat" });
    expect(() => createModelFromConfig(config, "plain")).toThrow(/未知的模型族/);
    expect(() => createModelFromConfig(config, "plain")).toThrow(/deepseek-chat/);
  });

  it("端点不存在 / 缺 key 都当场报错", () => {
    expect(() => createModelFromConfig(configOf({ endpointId: "nope" }), "plain")).toThrow(
      /is not configured/,
    );

    const noKey = configOf();
    noKey.endpoints[0]!.apiKey = "";
    expect(() => createModelFromConfig(noKey, "plain")).toThrow(/API key/);
  });

  it("模型不存在当场报错", () => {
    expect(() => createModelFromConfig(configOf(), "nope")).toThrow(/Model "nope" not found/);
  });
});
