import { AgentNS, type ChatParams, type ChatRequest, type ModelDeclaration } from "@ai-zen/agents-core";

import type { Translator } from "../../app/translator/index.js";
import type { ModelAssetSource } from "./EndpointModel.js";

export interface NeutralTextSection {
  type: "text";
  text: string;
}

export interface NeutralImageSection {
  type: "image_url";
  url: string;
}

export interface NeutralFileSection {
  type: "file";
  file_id?: string;
  file_data?: string;
  filename?: string;
}

export type NeutralSection = NeutralTextSection | NeutralImageSection | NeutralFileSection;

export interface NeutralMessage {
  role: AgentNS.Role;
  content?: string | NeutralSection[];
  name?: string;
  tool_call_id?: string;
  tool_calls?: AgentNS.ToolCall[];
  function_call?: AgentNS.FunctionCall;
  reasoning?: AgentNS.Reasoning;
  model_id?: string;
  failed?: boolean;
}

export interface NeutralRequest {
  params: ChatParams;
  messages: readonly NeutralMessage[];
  tools: readonly AgentNS.ToolDefine[];
}

export interface NeutralDeps {
  readonly assets?: ModelAssetSource;
  readonly declaration: ModelDeclaration;
  readonly endpoint_id?: string;
  readonly t: Translator;
}

export async function neutralRequestOf(
  request: ChatRequest,
  deps: NeutralDeps,
): Promise<NeutralRequest> {
  const encoded = new Map<string, string>();
  const messages: NeutralMessage[] = [];
  for (const message of request.messages) {
    messages.push({
      role: message.role,
      content: await neutralContentOf(message, deps, encoded),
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
  return `// this message was pushed automatically by ${source.label} (${new Date(message.created_at).toISOString()})\n\n`;
}

async function neutralContentOf(
  message: AgentNS.Message,
  deps: NeutralDeps,
  encoded: Map<string, string>,
): Promise<string | NeutralSection[] | undefined> {
  const content = message.content;
  if (content === undefined) return undefined;

  const note = inboxNoteOf(message);
  if (typeof content === "string") return note === undefined ? content : `${note}${content}`;

  const sections: NeutralSection[] = [];
  if (note !== undefined) sections.push({ type: "text", text: note });
  for (const section of content) {
    sections.push(section.type === "asset" ? await assetSectionOf(section, deps, encoded) : section);
  }
  return sections;
}

async function assetSectionOf(
  block: AgentNS.AssetSection,
  deps: NeutralDeps,
  encoded: Map<string, string>,
): Promise<NeutralSection> {
  const row = deps.assets?.rowOf(block.asset_id);
  if (row === undefined) {
    return textSection(
      deps.t("附件 {asset_id} 已不存在（可能已被删除）", { asset_id: block.asset_id }),
    );
  }
  const name = row.name ?? block.asset_id;
  const bytes = await deps.assets?.bytesOf(block.asset_id);
  if (bytes === undefined) {
    return textSection(
      deps.t("附件 {name} 已不存在：本宿主上没有它的字节（可能已被删除）", { name }),
    );
  }
  const mime = block.mime_type ?? row.mime;
  const kind = mime.startsWith("image/") ? "image" : "file";
  if (!deps.declaration.input.includes(kind)) {
    return textSection(
      kind === "image"
        ? deps.t("附件 {name} 没有随本次请求发出：当前模型不支持图片输入（请改用支持视觉的模型查看它）", {
            name,
          })
        : deps.t("附件 {name} 没有随本次请求发出：当前模型不支持文件输入", { name }),
    );
  }
  if (deps.endpoint_id !== undefined) {
    const file_id = deps.assets?.fileIdOf(block.asset_id, deps.endpoint_id);
    if (file_id !== undefined) return { type: "file", file_id };
  }
  const dataUrl = encoded.get(block.asset_id) ?? `data:${mime};base64,${Buffer.from(bytes).toString("base64")}`;
  encoded.set(block.asset_id, dataUrl);
  if (kind === "image") return { type: "image_url", url: dataUrl };
  return { type: "file", file_data: dataUrl, filename: block.label ?? row.name ?? undefined };
}

function textSection(text: string): NeutralSection {
  return { type: "text", text };
}
