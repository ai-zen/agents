import type { AgentNS, ModelDeclaration, ToolCallContext } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import { describe } from "../../app/document.js";
import { assetSectionOf } from "../asset/records.js";
import { guardOutput, headTailPreview, type GuardDumpFile } from "../builtin-tools/outputGuard.js";
import type { EndpointRow } from "../models/records.js";

export type McpToolDeps = Pick<
  App,
  "models" | "settings" | "assets" | "mcp" | "clock" | "translator"
>;

export interface MediaContext {
  readonly model: ModelDeclaration | undefined;
  readonly endpoint: EndpointRow | undefined;
  readonly provider_session_id: string | undefined;

  readonly limit: number;
}

export function mediaOf(ctx: ToolCallContext, deps: McpToolDeps): MediaContext {
  return {
    model: ctx.agent?.model?.declaration,

    endpoint: deps.models.endpoint(ctx.agent?.model?.endpoint_id ?? ""),
    provider_session_id: ctx.session_id,

    limit: deps.settings.scoped({ cwd: ctx.cwd }).max_tool_output,
  };
}

const EXT_BY_MIME: Readonly<Record<string, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "audio/wav": "wav",
  "audio/mpeg": "mp3",
  "application/pdf": "pdf",
};

async function mediaSection(
  data: string,
  mime: string,
  deps: McpToolDeps,
  media: MediaContext,
): Promise<AgentNS.MessageContentSection> {
  const extension = EXT_BY_MIME[mime] ?? "bin";
  const filename = `mcp-media-${deps.clock.now()}.${extension}`;

  if (mime.startsWith("image/") && !(media.model?.input.includes("image") ?? true)) {
    return {
      type: "text",
      text: `[Image] ${filename} (the current model does not support image input; use a vision-capable model to view it)`,
    };
  }

  try {
    const row = await deps.assets.put(new Uint8Array(Buffer.from(data, "base64")), {
      mime,
      name: filename,

      ...(media.endpoint === undefined ? {} : { endpoint: media.endpoint }),
      ...(media.provider_session_id === undefined
        ? {}
        : { provider_session_id: media.provider_session_id }),
    });
    return assetSectionOf(row);
  } catch (cause) {
    return { type: "text", text: `[media] Failed to convert (${mime}): ${describe(cause)}` };
  }
}

export async function resourceSection(
  item: unknown,
  deps: McpToolDeps,
  media: MediaContext,
): Promise<AgentNS.MessageContentSection> {
  const block = (item ?? {}) as { text?: unknown; blob?: unknown; mimeType?: unknown };
  if (typeof block.text === "string") return { type: "text", text: block.text };
  if (typeof block.blob === "string") {
    return await mediaSection(
      block.blob,
      typeof block.mimeType === "string" ? block.mimeType : "application/octet-stream",
      deps,
      media,
    );
  }
  return { type: "text", text: JSON.stringify(item) };
}

async function toMessageSection(
  block: unknown,
  deps: McpToolDeps,
  media: MediaContext,
): Promise<AgentNS.MessageContentSection> {
  const content = (block ?? {}) as {
    type?: string;
    data?: unknown;
    mimeType?: unknown;
    resource?: unknown;
    name?: unknown;
    uri?: unknown;
    text?: unknown;
  };
  switch (content.type) {
    case "image":
      return await mediaSection(
        typeof content.data === "string" ? content.data : "",
        typeof content.mimeType === "string" ? content.mimeType : "image/png",
        deps,
        media,
      );

    case "audio":
      return await mediaSection(
        typeof content.data === "string" ? content.data : "",
        typeof content.mimeType === "string" ? content.mimeType : "audio/wav",
        deps,
        media,
      );

    case "resource":
      return await resourceSection(content.resource, deps, media);

    case "resource_link": {
      const parts = [content.name, content.uri, content.mimeType].filter(
        (part): part is string => typeof part === "string" && part !== "",
      );
      return { type: "text", text: `[resource_link] ${parts.join(" · ")}` };
    }

    case "text":
      return { type: "text", text: typeof content.text === "string" ? content.text : "" };

    default:
      return { type: "text", text: JSON.stringify(block) };
  }
}

interface McpCallOutput {
  readonly sections: readonly AgentNS.MessageContentSection[];

  readonly fullText: string;

  readonly chars: number;

  readonly isError: boolean;
}

async function protectCallOutput(
  tool: string,
  output: McpCallOutput,
  limit: number,
): Promise<AgentNS.ToolResult> {
  const { sections, fullText, chars, isError } = output;

  const guarded = await guardOutput({
    tool,
    content: output,
    isOverLimit: (value) => value.chars > limit,
    dump: (_dir, value): readonly GuardDumpFile[] => [
      { name: "result.txt", content: value.fullText },
    ],
    buildWarning: (ctx) => {
      const preview = headTailPreview(fullText);
      return JSON.stringify({
        outputTooLarge: true,
        ...(isError ? { isError: true } : {}),
        warning:
          `Text output too large: ${chars} characters, exceeding the limit of ${limit} characters. ` +
          `The full text has been written to disk (result.txt); use read to page through it.`,
        files: ctx.files,
        chars,
        ...preview,
      });
    },
  });

  if (typeof guarded === "string") {
    const collapsed: AgentNS.MessageContentSection[] = [];
    let placed = false;
    for (const section of sections) {
      if (section.type === "text") {
        if (!placed) {
          collapsed.push({ type: "text", text: guarded });
          placed = true;
        }
        continue;
      }
      collapsed.push(section);
    }

    return collapsed.length === 1 && collapsed[0].type === "text" ? collapsed[0].text : collapsed;
  }

  const hasMedia = sections.some((section) => section.type !== "text");
  if (!hasMedia) return isError ? `❌ Tool execution failed:\n${fullText}` : fullText;
  return isError ? [{ type: "text", text: "❌ Tool execution failed:" }, ...sections] : sections;
}

export async function contentOf(
  tool: string,
  sections: readonly AgentNS.MessageContentSection[],
  raw: unknown,
  media: MediaContext,
): Promise<AgentNS.ToolResult> {
  const isError = Boolean((raw as { isError?: boolean } | null)?.isError);

  if (sections.length === 0) {
    const json = JSON.stringify(raw);
    return await protectCallOutput(
      tool,
      {
        sections: [{ type: "text", text: json }],
        fullText: json,
        chars: json.length,
        isError,
      },
      media.limit,
    );
  }

  const textSections = sections.filter(
    (section): section is AgentNS.TextContentSection => section.type === "text",
  );
  const fullText = textSections.map((section) => section.text).join("\n");
  const chars = textSections.reduce((total, section) => total + section.text.length, 0);

  return await protectCallOutput(tool, { sections, fullText, chars, isError }, media.limit);
}

export async function callResultToContent(
  raw: unknown,
  tool: string,
  deps: McpToolDeps,
  media: MediaContext,
): Promise<AgentNS.ToolResult> {
  const contents = (raw as { content?: unknown[] } | null)?.content ?? [];

  const sections = await Promise.all(contents.map((block) => toMessageSection(block, deps, media)));
  return await contentOf(tool, sections, raw, media);
}
