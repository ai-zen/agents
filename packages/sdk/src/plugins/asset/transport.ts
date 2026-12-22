import type { AgentNS, AgentHooks, InnerLoopContext } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";

export type AssetTransportDeps = Pick<App, "assets" | "translator">;

export function assetTransportHooks(deps: AssetTransportDeps): AgentHooks {
  return {
    async onInnerLoopStart({ agent, request }: InnerLoopContext): Promise<void> {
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
          outgoing[at] = await wireSectionOf(deps, block, acceptsImages, encoded, endpointId);
        }
        message.content = outgoing;
      }
    },
  };
}

async function wireSectionOf(
  deps: AssetTransportDeps,
  block: AgentNS.AssetImageSection,
  acceptsImages: boolean,
  encoded: Map<string, string>,
  endpointId: string | undefined,
): Promise<AgentNS.MessageContentSection> {
  const row = deps.assets.get(block.assetId);
  if (row === undefined) {
    return note(
      deps.translator.t("附件 {assetId} 已不存在（可能已被删除）", { assetId: block.assetId }),
    );
  }
  const bytes = await deps.assets.bytesOf(block.assetId);
  if (bytes === undefined) {
    return note(
      deps.translator.t("附件 {name} 已不存在：本宿主上没有它的字节（可能已被删除）", {
        name: row.name ?? block.assetId,
      }),
    );
  }

  if (!acceptsImages) {
    return note(
      deps.translator.t(
        "附件 {name} 没有随本次请求发出：当前模型不支持图片输入（请改用支持视觉的模型查看它）",
        { name: row.name ?? block.assetId },
      ),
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
