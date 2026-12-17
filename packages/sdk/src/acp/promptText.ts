/**
 * `session/prompt` 里的那几个内容块折成宿主那一条投递的 `content`：整句全是文字时是一句话，夹了图
 * 就是一组内容段（段的次序与客户端给的一样）。
 *
 * 块的形状由 SDK 的 schema 先卡过一遍；这里管的是「本进程认哪几种」—— 折出来的那一句里，相邻的
 * 文本块直接相连，`resource_link` 各自占一行（名字与 URI）；`image` 块先走 `asset.upload` 落成
 * 宿主的素材，交回的那个素材行折成正文里的本机图片块。别的块一律按入参不成立拒掉，句子说清是哪
 * 一种：音频与内嵌资源在我们的内核里没有对应的段（`AgentNS.MessageContentSection` 那四支里没有
 * 它们），字节超上限的图也不截断 —— 截断过的图片是另一张图，用户还会以为它完整地发出去了。
 * 这里会出什么错：认不出的块静默丢掉，用户贴进来的东西一个字都没到模型那里，而这一条却答
 * 「已收下」，他只能在回话里看出不对；图的落域失败如果吞掉、退回成「只发文字」，用户贴的那一张就
 * 被默默扔了。
 */
import type { AgentNS } from "@ai-zen/agents-core";

import { base64ByteLength, MAX_ASSET_BYTES } from "../asset/procedures.js";
import { invalidParams } from "./failures.js";

/**
 * 把一张图落成宿主素材的那一口：`asset.upload`（`{ base64, mime }` → 素材行）交给这一层的口子，
 * 交回来的是正文里那一段本机图片块。
 *
 * 为什么是注入而不是在这里查：这一层只做折算，手上没有连接；`sessionId` 那一格（它决定这份字节
 * 落在哪台端点上）由 `agent.ts` 那边在闭包里带着。这一口上抛什么，这一条 `session/prompt` 就
 * 失败什么 —— 不退回成「只发文字」。
 */
export type UploadImage = (image: {
  readonly base64: string;
  readonly mime: string;
}) => Promise<AgentNS.AssetImageSection>;

/** 折出来的那一段：几句话（文字块与 `resource_link` 攒的），或者一张落好域的图 */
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

  /** 把手里的这几行收成一段；一行都没有就不占一个位子（空文字不该在正文里多出一块） */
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
      // 量与落盘前先量一次：超限的那一份连上传都不必走。上限那个数与量字节那一份公式都在
      // `asset/procedures.ts` 那一处，这一层不另量
      const bytes = base64ByteLength(data);
      if (bytes > MAX_ASSET_BYTES) {
        throw invalidParams(
          `Cannot send this prompt: one image is ${bytes} bytes, more than the ` +
            `${MAX_ASSET_BYTES} bytes (4MB) this host takes`,
        );
      }
      // 图前面攒着的那几行先落成一段，段的次序就是客户端给的次序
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

  // 整句全是文字时交回一句话，与图那一笔之前逐字相同：那一格（`message.content` 是字符串）读它的人
  // 一行都不必改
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
