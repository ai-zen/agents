import type { AgentNS, AgentHooks, InnerLoopContext } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";

export type AssetTransportDeps = Pick<App, "assets">;

export function assetTransportHooks(deps: AssetTransportDeps): AgentHooks {
  return {
    onInnerLoopStart({ agent, request }: InnerLoopContext): void {

      const acceptsImages = agent.model.declaration.input.includes("image");

      const encoded = new Map<string, string>();

      const endpointId = agent.model.endpointId;

      for (const message of request.messages) {
        const blocks = message.content;

        if (!Array.isArray(blocks)) continue;

        if (!blocks.some((block) => block.type === "image")) continue;

        const outgoing = [...blocks];
        for (let at = 0; at < outgoing.length; at += 1) {
          const block = outgoing[at]!;
          if (block.type !== "image") continue;
          outgoing[at] = wireSectionOf(deps, block, acceptsImages, encoded, endpointId);
        }
        message.content = outgoing;
      }
    },
  };
}

function wireSectionOf(
  deps: AssetTransportDeps,
  block: AgentNS.AssetImageSection,
  acceptsImages: boolean,
  encoded: Map<string, string>,
  endpointId: string | undefined,
): AgentNS.MessageContentSection {

  const row = deps.assets.get(block.assetId);
  if (row === undefined) {
    return note(`Attachment ${block.assetId} is gone (it may have been deleted)`);
  }
  const bytes = deps.assets.bytesOf(block.assetId);
  if (bytes === undefined) {
    return note(
      `Attachment ${row.name ?? block.assetId} is gone: this host has no bytes for it (it may have been deleted)`,
    );
  }

  if (!acceptsImages) {
    return note(
      `Attachment ${row.name ?? block.assetId} was not sent: the current model does not support image input ` +
        `(use a vision-capable model to view it)`,
    );
  }

  if (endpointId !== undefined) {
    const fileId = deps.assets.fileIdOf(block.assetId, endpointId);
    if (fileId !== undefined) return { type: "file", file_id: fileId };
  }

  const mime = block.mimeType ?? row.mime;
  const cached = encoded.get(block.assetId);
  const url = cached ?? `data:${mime};base64,${Buffer.from(bytes).toString("base64")}`;
  if (cached === undefined) encoded.set(block.assetId, url);
  return { type: "image_url", image_url: { url } };
}

function note(text: string): AgentNS.MessageContentSection {
  return { type: "text", text };
}
