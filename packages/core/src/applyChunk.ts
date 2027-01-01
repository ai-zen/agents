import type { AgentNS } from "./AgentNS.js";

export function applyChunk(receiver: AgentNS.Message, delta: AgentNS.Delta): void {
  if (delta?.content) applyContent(receiver, delta.content);
  if (delta?.tool_calls) applyToolCalls(receiver, delta.tool_calls);
  if (delta?.function_call) applyFunctionCall(receiver, delta.function_call);
  if (delta?.reasoning) applyReasoning(receiver, delta.reasoning);
  applyMeta(receiver, delta);
}

function applyContent(
  receiver: AgentNS.Message,
  content: NonNullable<AgentNS.Delta["content"]>,
): void {
  if (!(content instanceof Array)) {
    if (receiver.content instanceof Array) {
      receiver.content.push({ type: "text", text: content });
      return;
    }
    if (typeof receiver.content != "string") receiver.content = "";
    receiver.content += content;
    return;
  }

  if (content.length === 0) return;
  if (!(receiver.content instanceof Array)) receiver.content = [];

  for (const deltaSection of content) {
    const index = deltaSection.index!;
    if (!receiver.content[index]) {
      receiver.content[index] = {
        index,
        type: deltaSection.type,
      } as AgentNS.MessageContentSection;
    }

    if (!("text" in deltaSection)) continue;
    const currentSection = receiver.content[index] as AgentNS.TextContentSection;
    currentSection["type"] = "text";
    currentSection["text"] ??= "";
    currentSection["text"] += deltaSection.text ?? "";
  }
}

function applyToolCalls(
  receiver: AgentNS.Message,
  toolCalls: NonNullable<AgentNS.Delta["tool_calls"]>,
): void {
  receiver.tool_calls ??= [];

  for (const deltaToolCall of toolCalls) {
    const index = deltaToolCall.index!;
    if (!receiver.tool_calls[index]) {
      receiver.tool_calls[index] = {
        ...deltaToolCall,
        index,
        function: {
          name: "",
          arguments: "",
          ...deltaToolCall.function,
        },
      };
    }

    const current = receiver.tool_calls[index]!;
    if (deltaToolCall.id) current["id"] = deltaToolCall.id;
    if (deltaToolCall.function?.name) current.function!.name = deltaToolCall.function.name;
    if (!deltaToolCall.function?.arguments) continue;

    const accumulated = current.function!.arguments ?? "";
    current.function!.arguments = deltaToolCall.function.arguments.startsWith(accumulated)
      ? deltaToolCall.function.arguments
      : accumulated + deltaToolCall.function.arguments;
  }
}

function applyFunctionCall(
  receiver: AgentNS.Message,
  functionCall: NonNullable<AgentNS.Delta["function_call"]>,
): void {
  receiver.function_call ??= {
    name: "",
    arguments: "",
    ...functionCall,
  };

  if (functionCall.name) receiver.function_call.name = functionCall.name;
  if (functionCall.arguments) {
    receiver.function_call.arguments =
      (receiver.function_call.arguments ?? "") + functionCall.arguments;
  }
}

function applyReasoning(
  receiver: AgentNS.Message,
  reasoning: NonNullable<AgentNS.Delta["reasoning"]>,
): void {
  if (reasoning.text) {
    const current = (receiver.reasoning ??= {});
    current.text = (current.text ?? "") + reasoning.text;
  }

  if (!reasoning.receipts?.length) return;
  const current = (receiver.reasoning ??= {});
  const receipts = (current.receipts ??= []);
  for (const receipt of reasoning.receipts) {
    const id = receipt["id"];
    const at = typeof id == "string" ? receipts.findIndex((item) => item["id"] === id) : -1;
    if (at < 0) receipts.push(receipt);
    else receipts[at] = receipt;
  }
}

function applyMeta(receiver: AgentNS.Message, delta: AgentNS.Delta): void {
  if (delta?.usage) receiver.usage = delta.usage;
  if (delta?.finish_reason) receiver.finish_reason = delta.finish_reason;
}
