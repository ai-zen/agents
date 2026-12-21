import type { AgentNS } from "@ai-zen/agents-core";
import { passThrough, type Translator } from "../../modules/translator/index.js";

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
      throw invalidParams(t("无法发送这一句：有一个内容块不是对象"));
    }
    const record = block as Record<string, unknown>;
    const type = record["type"];

    if (type === "text") {
      const body = record["text"];
      if (typeof body !== "string") {
        throw invalidParams(t("无法发送这一句：文本块没有带文本"));
      }
      text += body;
      continue;
    }

    if (type === "resource_link") {
      const uri = record["uri"];
      const name = record["name"];
      if (typeof uri !== "string" || typeof name !== "string") {
        throw invalidParams(t("无法发送这一句：resource_link 块需要同时带 uri 与 name"));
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
        throw invalidParams(t("无法发送这一句：图片块没有带数据"));
      }
      if (typeof mime !== "string" || mime === "") {
        throw invalidParams(t("无法发送这一句：图片块没有带 mimeType"));
      }

      const bytes = base64ByteLength(data);
      if (bytes > MAX_ASSET_BYTES) {
        throw invalidParams(
          t("无法发送这一句：单张图片为 {bytes} 字节，超过了本宿主接受的 {limit} 字节（4MB）", {
            bytes,
            limit: MAX_ASSET_BYTES,
          }),
        );
      }

      closeLines();
      pieces.push({ kind: "image", section: await uploadImage({ base64: data, mime }) });
      continue;
    }

    if (type === "audio") {
      throw invalidParams(t("无法发送这一句：本宿主没有音频内容，audio 块无法落地"));
    }

    if (type === "resource") {
      throw invalidParams(t("无法发送这一句：本宿主不接受内嵌资源，resource 块无法落地"));
    }

    throw invalidParams(
      t("无法发送这一句：本 agent 只接受 text、resource_link 与 image 块，不接受 {kind}", {
        kind: String(type),
      }),
    );
  }

  closeLines();

  if (pieces.every((piece) => piece.kind === "lines")) {
    const folded = pieces
      .flatMap((piece) => (piece.kind === "lines" ? piece.lines : []))
      .join("\n");
    if (folded === "") {
      throw invalidParams(t("无法发送这一句：它完全没有文本"));
    }
    return folded;
  }

  return pieces.map((piece) =>
    piece.kind === "lines"
      ? ({ type: "text", text: piece.lines.join("\n") } as AgentNS.MessageContentSection)
      : piece.section,
  );
}
