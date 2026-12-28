import { describe, expect, it } from "vitest";

import { ChatCompletionsModel } from "./ChatCompletionsModel.js";
import { hoistsSystemMessages, type EndpointModelOptions } from "./EndpointModel.js";
import { MessagesModel } from "./MessagesModel.js";
import { ResponsesModel } from "./ResponsesModel.js";

const OPTIONS: EndpointModelOptions = {
  id: "test-model",
  wireName: "test-model",
  declaration: { input: ["text"], tools: false },
  base_url: "http://127.0.0.1:1/v1",
  api_key: "system-messages-test",
};

describe("一条 system 消息在这一面的信封里落在哪儿", () => {
  it("chat 面：原处（`role: message.role` 原样发出去）", () => {
    expect(new ChatCompletionsModel(OPTIONS).systemMessages).toBe("in-place");
  });

  it("responses 面：原处（条目按历史那个次序摆）", () => {
    expect(new ResponsesModel(OPTIONS).systemMessages).toBe("in-place");
  });

  it("messages 面：提到请求体顶层（`messages` 里只容 user / assistant）", () => {
    expect(new MessagesModel(OPTIONS).systemMessages).toBe("hoisted-to-top");
  });
});

describe("hoistsSystemMessages 读的就是上面那一格", () => {
  it("三个面各自的答案", () => {
    expect(hoistsSystemMessages(new ChatCompletionsModel(OPTIONS))).toBe(false);
    expect(hoistsSystemMessages(new ResponsesModel(OPTIONS))).toBe(false);
    expect(hoistsSystemMessages(new MessagesModel(OPTIONS))).toBe(true);
  });
});
