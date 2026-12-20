import type { AgentNS } from "./AgentNS.js";

export function applyChunk(receiver: AgentNS.Message, delta: AgentNS.Delta): void {
  if (delta?.content) {
    if (delta.content instanceof Array) {

      if (delta.content.length > 0) {
        if (!(receiver.content instanceof Array)) {
          receiver.content = [];
        }

        for (const deltaSection of delta.content) {
          const index = deltaSection.index!;

          if (!receiver.content[index]) {

            receiver.content[index] = {
              index,
              type: deltaSection.type,
            } as AgentNS.MessageContentSection;
          }

          if ("image_url" in deltaSection) {
            const currentSection = receiver.content[index] as AgentNS.ImageUrlContentSection;
            currentSection["type"] = "image_url";
            currentSection["image_url"] ??= { url: "" };

            currentSection["image_url"].url += deltaSection.image_url?.url ?? "";
            if (deltaSection.image_url?.detail) {
              currentSection["image_url"].detail = deltaSection.image_url.detail;
            }
          }

          if ("text" in deltaSection) {
            const currentSection = receiver.content[index] as AgentNS.TextContentSection;
            currentSection["type"] = "text";
            currentSection["text"] ??= "";
            currentSection["text"] += deltaSection.text ?? "";
          }
        }
      }
    } else {

      if (receiver.content instanceof Array) {
        receiver.content.push({ type: "text", text: delta.content });
      } else {
        if (typeof receiver.content != "string") {
          receiver.content = "";
        }

        receiver.content += delta.content;
      }
    }
  }

  if (delta?.tool_calls) {
    if (!receiver.tool_calls) {
      receiver.tool_calls = [];
    }

    for (const deltaToolCall of delta.tool_calls) {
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

      if (deltaToolCall.id) {
        receiver.tool_calls[index]["id"] = deltaToolCall.id;
      }

      if (deltaToolCall.function?.name) {
        receiver.tool_calls[index]["function"]!["name"] = deltaToolCall.function.name;
      }

      if (deltaToolCall.function?.arguments) {

        const accumulated = receiver.tool_calls[index]["function"]!["arguments"] ?? "";

        if (deltaToolCall.function.arguments.startsWith(accumulated)) {
          receiver.tool_calls[index]["function"]!["arguments"] = deltaToolCall.function.arguments;
        } else {
          receiver.tool_calls[index]["function"]!["arguments"] =
            accumulated + deltaToolCall.function.arguments;
        }
      }
    }
  }

  if (delta?.function_call) {
    if (!receiver.function_call) {
      receiver.function_call = {
        name: "",
        arguments: "",
        ...delta.function_call,
      };
    }

    if (delta.function_call.name) {
      receiver.function_call!.name = delta.function_call.name;
    }

    if (delta.function_call.arguments) {
      receiver.function_call!.arguments =
        (receiver.function_call!.arguments ?? "") + delta.function_call.arguments;
    }
  }

  if (delta?.reasoning) {
    if (delta.reasoning.text) {
      const reasoning = (receiver.reasoning ??= {});

      reasoning.text = (reasoning.text ?? "") + delta.reasoning.text;
    }

    if (delta.reasoning.receipts?.length) {
      const reasoning = (receiver.reasoning ??= {});
      const receipts = (reasoning.receipts ??= []);

      for (const receipt of delta.reasoning.receipts) {

        const id = receipt["id"];
        const at = typeof id == "string" ? receipts.findIndex((item) => item["id"] === id) : -1;

        if (at < 0) {
          receipts.push(receipt);
        } else {
          receipts[at] = receipt;
        }
      }
    }
  }

  if (delta?.usage) receiver.usage = delta.usage;
  if (delta?.finish_reason) receiver.finish_reason = delta.finish_reason;
}
