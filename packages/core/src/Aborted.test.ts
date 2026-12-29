import { describe, expect, it } from "vitest";

import { AgentNS } from "./AgentNS.js";
import { isSendable, keepsAbortedAnswer, reconcileAborted } from "./Aborted.js";
import { Message } from "./Message.js";

const REASON = "the user interrupted the session";

function callOf(id: string | undefined, name: string | undefined): AgentNS.ToolCall {
  return {
    index: 0,
    ...(id === undefined ? {} : { id }),
    type: "function",
    function: { name: name ?? "", arguments: "{}" },
  };
}

function assistant(options: Partial<AgentNS.Message> = {}): Message {
  return new Message({ role: AgentNS.Role.Assistant, ...options });
}

function tool(id: string, content = "", status = AgentNS.MessageStatus.Completed): Message {
  return new Message({
    role: AgentNS.Role.Tool,
    tool_call_id: id,
    name: "exec",
    content,
    status,
  });
}

function shape(messages: readonly AgentNS.Message[]): string[] {
  return messages.map((message) => {
    if (message.role === AgentNS.Role.Tool) {
      return `tool:${message.tool_call_id}[${message.status}]=${String(message.content)}`;
    }
    if (message.role === AgentNS.Role.Assistant) {
      const calls = (message.tool_calls ?? []).map((call) => call.id);
      return `assistant[${message.status}:${calls.join("|")}]${String(message.content ?? "")}`;
    }
    return message.role;
  });
}

describe("reconcileAborted：被中断的那一轮留在历史里，状态不抹平", () => {
  it("keep：已吐 tool_calls 就被打断的助手保持 abort，缺的结果补一条 abort 带理由", () => {
    const messages: AgentNS.Message[] = [
      Message.User("问一句"),
      assistant({
        status: AgentNS.MessageStatus.Aborted,
        content: "我看看",
        tool_calls: [callOf("call-1", "exec"), callOf("call-2", "read")],
      }),
    ];

    expect(reconcileAborted(messages, "keep", REASON)).toEqual([]);
    expect(shape(messages)).toEqual([
      "user",
      "assistant[abort:call-1|call-2]我看看",
      `tool:call-1[abort]=${REASON}`,
      `tool:call-2[abort]=${REASON}`,
    ]);
  });

  it("keep：不能发送的半截调用被剔掉，剔完没有调用就按纯文本回答处理", () => {
    const partial: AgentNS.Message[] = [
      assistant({
        status: AgentNS.MessageStatus.Aborted,
        tool_calls: [callOf("call-1", "exec"), callOf("call-2", undefined)],
      }),
    ];
    reconcileAborted(partial, "keep", REASON);
    expect(shape(partial)).toEqual(["assistant[abort:call-1]", `tool:call-1[abort]=${REASON}`]);

    const empty: AgentNS.Message[] = [
      assistant({ status: AgentNS.MessageStatus.Aborted, tool_calls: [callOf(undefined, "")] }),
    ];
    reconcileAborted(empty, "keep", REASON);
    expect(empty).toEqual([]);

    const spoken: AgentNS.Message[] = [
      assistant({
        status: AgentNS.MessageStatus.Aborted,
        content: "说到一半",
        tool_calls: [callOf(undefined, "")],
      }),
    ];
    reconcileAborted(spoken, "keep", REASON);
    expect(shape(spoken)).toEqual(["assistant[abort:]说到一半"]);
    expect(spoken[0]?.tool_calls).toBeUndefined();
  });

  it("keep：工具跑起来后被打断，空结果补理由、已有输出原样保留；完成与出错的保持原状", () => {
    const messages: AgentNS.Message[] = [
      assistant({
        status: AgentNS.MessageStatus.Completed,
        tool_calls: [callOf("call-1", "exec")],
      }),
      tool("call-1", "", AgentNS.MessageStatus.Aborted),
      assistant({
        status: AgentNS.MessageStatus.Completed,
        tool_calls: [callOf("call-2", "exec")],
      }),
      tool("call-2", "已经有的输出", AgentNS.MessageStatus.Aborted),
      assistant({
        status: AgentNS.MessageStatus.Completed,
        tool_calls: [callOf("call-3", "exec"), callOf("call-4", "exec")],
      }),
      tool("call-3", "好了", AgentNS.MessageStatus.Completed),
      tool("call-4", "tool exec failed: 炸了", AgentNS.MessageStatus.Error),
    ];

    reconcileAborted(messages, "keep", REASON);

    expect(shape(messages)).toEqual([
      "assistant[completed:call-1]",
      `tool:call-1[abort]=${REASON}`,
      "assistant[completed:call-2]",
      "tool:call-2[abort]=已经有的输出",
      "assistant[completed:call-3|call-4]",
      "tool:call-3[completed]=好了",
      "tool:call-4[error]=tool exec failed: 炸了",
    ]);
  });

  it("keep：纯文本的半截回答保持 abort，什么都没有的空占位丢掉", () => {
    const spoken: AgentNS.Message[] = [
      assistant({ status: AgentNS.MessageStatus.Aborted, content: "说到一半" }),
    ];
    reconcileAborted(spoken, "keep", REASON);
    expect(shape(spoken)).toEqual(["assistant[abort:]说到一半"]);

    const bare: AgentNS.Message[] = [
      Message.User("问一句"),
      assistant({ status: AgentNS.MessageStatus.Aborted, content: "" }),
    ];
    expect(reconcileAborted(bare, "keep", REASON)).toHaveLength(1);
    expect(shape(bare)).toEqual(["user"]);
  });

  it("keep：对不上调用的结果（孤儿）删掉", () => {
    const messages: AgentNS.Message[] = [
      assistant({
        status: AgentNS.MessageStatus.Completed,
        tool_calls: [callOf("call-1", "exec")],
      }),
      tool("call-1", "好了"),
      tool("call-9", "谁的结果"),
    ];

    expect(reconcileAborted(messages, "keep", REASON)).toHaveLength(1);
    expect(shape(messages)).toEqual(["assistant[completed:call-1]", "tool:call-1[completed]=好了"]);
  });

  it("drop：助手与它已有的结果一起移除", () => {
    const messages: AgentNS.Message[] = [
      Message.User("问一句"),
      assistant({
        status: AgentNS.MessageStatus.Completed,
        tool_calls: [callOf("call-1", "exec"), callOf(undefined, "")],
      }),
      tool("call-1", "", AgentNS.MessageStatus.Aborted),
      tool("call-2", "对不上任何调用的结果"),
    ];

    expect(reconcileAborted(messages, "drop", REASON)).toHaveLength(3);
    expect(shape(messages)).toEqual(["user"]);
  });

  it("半截 arguments 发不了：改成 {}，调用与结果照样配对", () => {
    const broken = (id: string, name: string): AgentNS.ToolCall => ({
      index: 0,
      id,
      type: "function",
      function: { name, arguments: '{"content": "说到一半' },
    });

    const fresh: AgentNS.Message[] = [
      assistant({ status: AgentNS.MessageStatus.Aborted, tool_calls: [broken("call-1", "exec")] }),
    ];
    reconcileAborted(fresh, "keep", REASON);
    expect(shape(fresh)).toEqual(["assistant[abort:call-1]", `tool:call-1[abort]=${REASON}`]);
    expect(fresh[0]?.tool_calls?.[0]?.function?.arguments).toBe("{}");

    const stale: AgentNS.Message[] = [
      assistant({
        status: AgentNS.MessageStatus.Completed,
        tool_calls: [broken("call-1", "exec")],
      }),
      tool("call-1", "上一趟写下的中断理由", AgentNS.MessageStatus.Aborted),
    ];
    expect(reconcileAborted(stale, "keep", REASON)).toEqual([]);
    expect(shape(stale)).toEqual([
      "assistant[completed:call-1]",
      "tool:call-1[abort]=上一趟写下的中断理由",
    ]);
    expect(stale[0]?.tool_calls?.[0]?.function?.arguments).toBe("{}");
  });

  it("pending / writing 的结果改成 abort 并补上理由；完成态助手缺结果的调用补 abort 结果", () => {
    const messages: AgentNS.Message[] = [
      assistant({
        status: AgentNS.MessageStatus.Completed,
        tool_calls: [callOf("call-1", "exec"), callOf("call-2", "read")],
      }),
      tool("call-1", "", AgentNS.MessageStatus.Pending),
    ];

    reconcileAborted(messages, "keep", REASON);

    expect(shape(messages)).toEqual([
      "assistant[completed:call-1|call-2]",
      `tool:call-1[abort]=${REASON}`,
      `tool:call-2[abort]=${REASON}`,
    ]);
  });

  it("没被打断的轮次一个字也不动", () => {
    const messages: AgentNS.Message[] = [
      assistant({
        status: AgentNS.MessageStatus.Completed,
        tool_calls: [callOf("call-1", "exec")],
      }),
      tool("call-1", "结果"),
    ];
    const before = shape(messages);

    expect(reconcileAborted(messages, "keep", REASON)).toEqual([]);
    expect(shape(messages)).toEqual(before);
  });
});

describe("isSendable：哪些消息进下一轮请求", () => {
  it("completed / abort / 没有状态都发；error 只发工具结果；pending / writing 与 omit 不发", () => {
    const of = (role: AgentNS.Role, status?: AgentNS.MessageStatus) =>
      new Message({ role, status, content: "字" });

    expect(isSendable(of(AgentNS.Role.Assistant))).toBe(true);
    expect(isSendable(of(AgentNS.Role.Assistant, AgentNS.MessageStatus.Completed))).toBe(true);
    expect(isSendable(of(AgentNS.Role.Assistant, AgentNS.MessageStatus.Aborted))).toBe(true);
    expect(isSendable(of(AgentNS.Role.Tool, AgentNS.MessageStatus.Aborted))).toBe(true);
    expect(isSendable(of(AgentNS.Role.Tool, AgentNS.MessageStatus.Error))).toBe(true);
    expect(isSendable(of(AgentNS.Role.Function, AgentNS.MessageStatus.Error))).toBe(true);
    expect(isSendable(of(AgentNS.Role.Assistant, AgentNS.MessageStatus.Error))).toBe(false);
    expect(isSendable(of(AgentNS.Role.Tool, AgentNS.MessageStatus.Pending))).toBe(false);
    expect(isSendable(of(AgentNS.Role.Tool, AgentNS.MessageStatus.Writing))).toBe(false);
    expect(
      isSendable(
        new Message({
          role: AgentNS.Role.Assistant,
          content: "字",
          status: AgentNS.MessageStatus.Completed,
          omit: true,
        }),
      ),
    ).toBe(false);
  });
});

describe("keepsAbortedAnswer：装回去之前先看这一轮会不会被保留", () => {
  it("keep 下有正文、思考或可发送的调用就算保留，drop 一律不保留", () => {
    const spoken = assistant({ status: AgentNS.MessageStatus.Aborted, content: "说到一半" });
    const bare = assistant({ status: AgentNS.MessageStatus.Aborted, content: "" });
    const calling = assistant({
      status: AgentNS.MessageStatus.Aborted,
      tool_calls: [callOf("call-1", "exec")],
    });

    expect(keepsAbortedAnswer(spoken, "keep")).toBe(true);
    expect(keepsAbortedAnswer(bare, "keep")).toBe(false);
    expect(keepsAbortedAnswer(calling, "keep")).toBe(true);
    expect(keepsAbortedAnswer(spoken, "drop")).toBe(false);
  });
});
