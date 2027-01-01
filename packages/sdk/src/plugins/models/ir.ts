import {
  AgentNS,
  type ChatParams,
  type ChatRequest,
  type ModelDeclaration,
} from "@ai-zen/agents-core";

import { canonicalSourceLabel } from "../../app/legacyLabels.js";
import type { Translator } from "../../app/translator/index.js";
import type { ModelAssetSource } from "./EndpointModel.js";

export interface IRTextSection {
  type: "text";
  text: string;
}

export interface IRImageSection {
  type: "image_url";
  url: string;
}

export interface IRFileSection {
  type: "file";
  file_id?: string;
  file_data?: string;
  filename?: string;
}

export type IRSection = IRTextSection | IRImageSection | IRFileSection;

export interface IRMessage {
  role: AgentNS.Role;
  content?: string | IRSection[];
  name?: string;
  tool_call_id?: string;
  tool_calls?: AgentNS.ToolCall[];
  function_call?: AgentNS.FunctionCall;
  reasoning?: AgentNS.Reasoning;
  model_id?: string;
  failed?: boolean;
}

export interface IRRequest {
  params: ChatParams;
  messages: readonly IRMessage[];
  tools: readonly AgentNS.ToolDefine[];
}

export interface IRDeps {
  readonly assets?: ModelAssetSource;
  readonly declaration: ModelDeclaration;
  readonly endpoint_id?: string;
  readonly t: Translator;
}

export async function irRequestOf(request: ChatRequest, deps: IRDeps): Promise<IRRequest> {
  const encoded = new Map<string, string>();
  const messages: IRMessage[] = [];
  for (const message of request.messages) {
    messages.push({
      role: message.role,
      content: await irContentOf(message, deps, encoded),
      name: message.name,
      tool_call_id: message.tool_call_id,
      tool_calls: message.tool_calls,
      function_call: message.function_call,
      reasoning: message.reasoning,
      model_id: message.model_id,
      failed:
        message.status === AgentNS.MessageStatus.Error ||
        message.status === AgentNS.MessageStatus.Aborted
          ? true
          : undefined,
    });
  }
  return { params: request.params, messages, tools: request.tools };
}

function inboxNoteOf(message: AgentNS.Message): string | undefined {
  const source = message.source;
  if (source === undefined || source.kind === "user") return undefined;
  return `// this message was pushed automatically by ${canonicalSourceLabel(source.label)} (${new Date(message.created_at).toISOString()})\n\n`;
}

async function irContentOf(
  message: AgentNS.Message,
  deps: IRDeps,
  encoded: Map<string, string>,
): Promise<string | IRSection[] | undefined> {
  const content = message.content;
  if (content === undefined) return undefined;

  const note = inboxNoteOf(message);
  if (typeof content === "string") return note === undefined ? content : `${note}${content}`;

  const sections: IRSection[] = [];
  if (note !== undefined) sections.push({ type: "text", text: note });
  for (const section of content) {
    sections.push(
      section.type === "asset" ? await assetSectionOf(section, deps, encoded) : section,
    );
  }
  return sections;
}

async function assetSectionOf(
  block: AgentNS.AssetSection,
  deps: IRDeps,
  encoded: Map<string, string>,
): Promise<IRSection> {
  const row = await deps.assets?.get(block.asset_id);
  if (row === undefined) {
    return textSection(
      deps.t("Attachment {asset_id} is gone (it may have been deleted)", {
        asset_id: block.asset_id,
      }),
    );
  }
  const name = row.name ?? block.asset_id;
  const bytes = await deps.assets?.bytesOf(block.asset_id);
  if (bytes === undefined) {
    return textSection(
      deps.t(
        "Attachment {name} is gone: this host has no bytes for it (it may have been deleted)",
        { name },
      ),
    );
  }
  const mime = block.mime_type ?? row.mime;
  const kind = mime.startsWith("image/") ? "image" : "file";
  if (!deps.declaration.input.includes(kind)) {
    return textSection(
      kind === "image"
        ? deps.t(
            "Attachment {name} was not sent: the current model does not support image input (use a vision-capable model to view it)",
            {
              name,
            },
          )
        : deps.t("Attachment {name} was not sent: the current model does not support file input", {
            name,
          }),
    );
  }
  if (deps.endpoint_id !== undefined) {
    const file_id = await deps.assets?.fileIdOf(block.asset_id, deps.endpoint_id);
    if (file_id !== undefined) return { type: "file", file_id };
  }
  const dataUrl =
    encoded.get(block.asset_id) ?? `data:${mime};base64,${Buffer.from(bytes).toString("base64")}`;
  encoded.set(block.asset_id, dataUrl);
  if (kind === "image") return { type: "image_url", url: dataUrl };
  return { type: "file", file_data: dataUrl, filename: block.label ?? row.name ?? undefined };
}

function textSection(text: string): IRSection {
  return { type: "text", text };
}
