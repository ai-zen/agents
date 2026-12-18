/**
 * 三个面各自声明的那一格事实：一条 `role: "system"` 的消息出网时落在哪儿。
 *
 * 判的是**三个面各自的取值**，不是谓词怎么写的 —— 取值错了，读它的那一处（`session.create` /
 * `session.resume` 的门）跟着错，而它不报错，只是多出一段位置保不住的 system。
 *
 * 为什么是这两个值：chat 面的 `wireMessage` 把 `role: message.role` 原样发出去，responses 面的
 * `formatMessages` 遇到 `Role.System` 就 `items.push({ role: "system", … })` —— 两面的位置都在原处；
 * messages 面的 `formatMessages` 把所有 system 提到请求体顶层一个字符串（多个用两个换行接起来），
 * 那一族的 `messages` 里只容 user / assistant —— 这是那一族的形状，不是我们选的。
 */
import { describe, expect, it } from "vitest";

import { ChatCompletionsModel } from "./ChatCompletionsModel.js";
import { hoistsSystemMessages, type EndpointModelOptions } from "./EndpointModel.js";
import { MessagesModel } from "./MessagesModel.js";
import { ResponsesModel } from "./ResponsesModel.js";

/** 造一台模型要的那几格：这几条用例一句都不发出去，端点指着一个没人听的地址 */
const OPTIONS: EndpointModelOptions = {
  id: "test-model",
  wireName: "test-model",
  declaration: { input: ["text"], tools: false },
  baseUrl: "http://127.0.0.1:1/v1",
  apiKey: "system-messages-test",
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
