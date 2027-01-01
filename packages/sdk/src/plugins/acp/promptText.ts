import type { AgentNS } from "@ai-zen/agents-core";
import { passThrough, type Translator } from "../../app/translator/index.js";

import { base64ByteLength, MAX_ASSET_BYTES } from "../asset/limits.js";
import { invalidParams } from "./failures.js";

export type UploadImage = (image: {
  readonly base64: string;
  readonly mime: string;
}) => Promise<AgentNS.AssetSection>;

type Piece =
  | { readonly kind: "lines"; readonly lines: readonly string[] }
  | { readonly kind: "image"; readonly section: AgentNS.AssetSection };

export async function promptText(
  prompt: readonly unknown[],
  uploadImage: UploadImage,
  t: Translator = passThrough,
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
      throw invalidParams(t("Cannot send this prompt: a content block is not an object"));
    }
    const record = block as Record<string, unknown>;
    const type = record["type"];

    if (type === "text") {
      const body = record["text"];
      if (typeof body !== "string") {
        throw invalidParams(t("Cannot send this prompt: a text block carries no text"));
      }
      text += body;
      continue;
    }

    if (type === "resource_link") {
      const uri = record["uri"];
      const name = record["name"];
      if (typeof uri !== "string" || typeof name !== "string") {
        throw invalidParams(
          t("Cannot send this prompt: a resource_link block needs both a uri and a name"),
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
        throw invalidParams(t("Cannot send this prompt: an image block carries no data"));
      }
      if (typeof mime !== "string" || mime === "") {
        throw invalidParams(t("Cannot send this prompt: an image block carries no mimeType"));
      }

      const bytes = base64ByteLength(data);
      if (bytes > MAX_ASSET_BYTES) {
        throw invalidParams(
          t(
            "Cannot send this prompt: one image is {bytes} bytes, more than the {limit} bytes (4MB) this host takes",
            {
              bytes,
              limit: MAX_ASSET_BYTES,
            },
          ),
        );
      }

      closeLines();
      pieces.push({ kind: "image", section: await uploadImage({ base64: data, mime }) });
      continue;
    }

    if (type === "audio") {
      throw invalidParams(
        t(
          'Cannot send this prompt: this host holds no audio content, so an "audio" block has nothing to become',
        ),
      );
    }

    if (type === "resource") {
      throw invalidParams(
        t(
          'Cannot send this prompt: this host takes no embedded resources, so a "resource" block has nothing to become',
        ),
      );
    }

    throw invalidParams(
      t(
        'Cannot send this prompt: this agent takes text, resource_link and image blocks, not "{kind}"',
        {
          kind: String(type),
        },
      ),
    );
  }

  closeLines();

  if (pieces.every((piece) => piece.kind === "lines")) {
    const folded = pieces
      .flatMap((piece) => (piece.kind === "lines" ? piece.lines : []))
      .join("\n");
    if (folded === "") {
      throw invalidParams(t("Cannot send this prompt: it carries no text at all"));
    }
    return folded;
  }

  return pieces.map((piece) =>
    piece.kind === "lines"
      ? ({ type: "text", text: piece.lines.join("\n") } as AgentNS.MessageContentSection)
      : piece.section,
  );
}
