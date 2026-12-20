import type { AgentNS } from "@ai-zen/agents-core";

import { base64ByteLength, MAX_ASSET_BYTES } from "../../modules/asset/limits.js";
import { invalidParams } from "./failures.js";

export type UploadImage = (image: {
  readonly base64: string;
  readonly mime: string;
}) => Promise<AgentNS.AssetImageSection>;

type Piece =
  | { readonly kind: "lines"; readonly lines: readonly string[] }
  | { readonly kind: "image"; readonly section: AgentNS.AssetImageSection };

export async function promptText(
  prompt: readonly unknown[],
  uploadImage: UploadImage,
): Promise<string | AgentNS.MessageContentSection[]> {
  const pieces: Piece[] = [];
  let lines: string[] = [];
  let text = "";

  const closeLines = (): void => {
    if (text !== "") {
      lines.push(text);
      text = "";
    }
    if (lines.length > 0) {
      pieces.push({ kind: "lines", lines });
      lines = [];
    }
  };

  for (const block of prompt) {
    if (typeof block !== "object" || block === null) {
      throw invalidParams("Cannot send this prompt: a content block is not an object");
    }
    const record = block as Record<string, unknown>;
    const type = record["type"];

    if (type === "text") {
      const body = record["text"];
      if (typeof body !== "string") {
        throw invalidParams("Cannot send this prompt: a text block carries no text");
      }
      text += body;
      continue;
    }

    if (type === "resource_link") {
      const uri = record["uri"];
      const name = record["name"];
      if (typeof uri !== "string" || typeof name !== "string") {
        throw invalidParams(
          "Cannot send this prompt: a resource_link block needs both a uri and a name",
        );
      }
      if (text !== "") {
        lines.push(text);
        text = "";
      }
      lines.push(`${name} (${uri})`);
      continue;
    }

    if (type === "image") {
      const data = record["data"];
      const mime = record["mimeType"];
      if (typeof data !== "string" || data === "") {
        throw invalidParams("Cannot send this prompt: an image block carries no data");
      }
      if (typeof mime !== "string" || mime === "") {
        throw invalidParams("Cannot send this prompt: an image block carries no mimeType");
      }

      const bytes = base64ByteLength(data);
      if (bytes > MAX_ASSET_BYTES) {
        throw invalidParams(
          `Cannot send this prompt: one image is ${bytes} bytes, more than the ` +
            `${MAX_ASSET_BYTES} bytes (4MB) this host takes`,
        );
      }

      closeLines();
      pieces.push({ kind: "image", section: await uploadImage({ base64: data, mime }) });
      continue;
    }

    if (type === "audio") {
      throw invalidParams(
        'Cannot send this prompt: this host holds no audio content, so an "audio" block has ' +
          "nothing to become",
      );
    }

    if (type === "resource") {
      throw invalidParams(
        'Cannot send this prompt: this host takes no embedded resources, so a "resource" block ' +
          "has nothing to become",
      );
    }

    throw invalidParams(
      `Cannot send this prompt: this agent takes text, resource_link and image blocks, not "${String(type)}"`,
    );
  }

  closeLines();

  if (pieces.every((piece) => piece.kind === "lines")) {
    const folded = pieces
      .flatMap((piece) => (piece.kind === "lines" ? piece.lines : []))
      .join("\n");
    if (folded === "") {
      throw invalidParams("Cannot send this prompt: it carries no text at all");
    }
    return folded;
  }

  return pieces.map((piece) =>
    piece.kind === "lines"
      ? ({ type: "text", text: piece.lines.join("\n") } as AgentNS.MessageContentSection)
      : piece.section,
  );
}
