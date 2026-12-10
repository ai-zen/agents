/**
 * `session/prompt` 里的那几个内容块折成一句话：这一层只认基线的那两种块。
 *
 * 块的形状由 SDK 的 schema 先卡过一遍；这里管的是「本进程认哪几种」——
 * 折出来的那一句里，相邻的文本块直接相连，`resource_link` 各自占一行（名字与 URI）。
 * 别的块一律按入参不成立拒掉：本进程没有广告过图片、音频与内嵌资源那几格。
 * 这里会出什么错：认不出的块静默丢掉，用户贴进来的东西一个字都没到模型那里，而这一条却答
 * 「已收下」，他只能在回话里看出不对。
 */
import { invalidParams } from "./failures.js";

export function promptText(prompt: readonly unknown[]): string {
  const lines: string[] = [];
  let text = "";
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

    throw invalidParams(
      `Cannot send this prompt: this agent takes text and resource_link blocks, not "${String(type)}"`,
    );
  }

  if (text !== "") lines.push(text);
  const folded = lines.join("\n");
  if (folded === "") {
    throw invalidParams("Cannot send this prompt: it carries no text at all");
  }
  return folded;
}
