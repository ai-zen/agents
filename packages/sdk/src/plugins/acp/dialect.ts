import type { AgentNS } from "@ai-zen/agents-core";

import { rpcErrorOf, type RpcErrorObject } from "./failures.js";
import {
  acpStandardUpdatesOf,
  type AcpNoticeUpdate,
  type AcpSessionInfoUpdate,
} from "./notices.js";
import { acpToolCallUpdatesOf, type AcpToolCallUpdate } from "./tools.js";

export type AcpContentBlock =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string; _meta: { assetId: string } };

export type AssetBytesOf = (
  assetId: string,
) => Promise<{ readonly mime: string; readonly base64: string } | undefined>;

export interface AcpMessageUpdate {
  readonly sessionUpdate: "user_message" | "agent_message";
  readonly messageId: string;
  readonly content: AcpContentBlock[];
}

export async function acpMessageUpdateOf(
  update: unknown,
  bytesOf: AssetBytesOf,
): Promise<AcpMessageUpdate | undefined> {
  if (typeof update !== "object" || update === null) return undefined;
  const record = update as Record<string, unknown>;
  const kind = record["sessionUpdate"];
  if (kind !== "user_message" && kind !== "agent_message") return undefined;
  const message = record["message"];
  if (typeof message !== "object" || message === null) return undefined;
  const id = (message as { id?: unknown }).id;
  if (typeof id !== "string" || id === "") return undefined;
  return {
    sessionUpdate: kind,
    messageId: id,
    content: await acpContentOf(message as AgentNS.Message, bytesOf),
  };
}

export interface AcpStateUpdate {
  readonly sessionUpdate: "state_update";
  readonly state: string;

  readonly error?: RpcErrorObject;
}

export function acpStateUpdateOf(update: unknown): AcpStateUpdate | undefined {
  if (typeof update !== "object" || update === null) return undefined;
  const record = update as Record<string, unknown>;
  if (record["sessionUpdate"] !== "state_update") return undefined;
  const folded: Record<string, unknown> = { ...record, sessionUpdate: "state_update" };
  let changed = false;
  if (record["state"] === "pending") {
    folded["state"] = "_pending";
    changed = true;
  }
  const error = rpcErrorIn(record["error"]);
  if (error !== undefined) {
    folded["error"] = error;
    changed = true;
  }
  return changed ? (folded as unknown as AcpStateUpdate) : undefined;
}

function rpcErrorIn(error: unknown): RpcErrorObject | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const record = error as Record<string, unknown>;
  const code = record["code"];
  const message = record["message"];
  if (typeof code !== "string" || typeof message !== "string") return undefined;
  return rpcErrorOf(code, message);
}

export async function acpContentOf(
  message: AgentNS.Message,
  bytesOf: AssetBytesOf,
): Promise<AcpContentBlock[]> {
  const content = (message as { content?: unknown }).content;
  if (content === undefined) return [];
  if (typeof content === "string") return [{ type: "text", text: content }];
  if (!Array.isArray(content)) return [];
  const blocks: AcpContentBlock[] = [];

  for (const section of content) blocks.push(await acpBlockOf(section, bytesOf));
  return blocks;
}

async function acpBlockOf(
  section: AgentNS.MessageContentSection,
  bytesOf: AssetBytesOf,
): Promise<AcpContentBlock> {
  if (typeof section !== "object" || section === null) {
    return { type: "text", text: unsendableNote(kindOfSection(section)) };
  }
  const record = section as { type?: unknown };
  switch (record.type) {
    case "text": {
      const text = (section as { text?: unknown }).text;
      return typeof text === "string"
        ? { type: "text", text }
        : { type: "text", text: noteOf("一块「text」，它没带文字") };
    }
    case "image":
      return imageBlockOf(section, bytesOf);
    default:
      return { type: "text", text: unsendableNote(kindOfSection(section)) };
  }
}

async function imageBlockOf(section: unknown, bytesOf: AssetBytesOf): Promise<AcpContentBlock> {
  const record = section as Record<string, unknown>;
  const assetId = record["assetId"];
  if (typeof assetId !== "string" || assetId === "") {
    return { type: "text", text: assetNoteOf(record, "这个内容块上也没有可用的素材 id") };
  }
  const bytes = await bytesOf(assetId);
  if (bytes === undefined) {
    return {
      type: "text",
      text: assetNoteOf(record, "它的字节取不到（素材删了，或者这一条查询没成）"),
    };
  }
  return { type: "image", data: bytes.base64, mimeType: bytes.mime, _meta: { assetId } };
}

function assetNoteOf(section: Record<string, unknown>, why: string): string {
  const facts: string[] = [];
  const assetId = section["assetId"];
  if (typeof assetId === "string" && assetId !== "") facts.push(`素材 id「${assetId}」`);
  const label = section["label"];
  if (typeof label === "string" && label !== "") facts.push(`名字「${label}」`);
  const mimeType = section["mimeType"];
  if (typeof mimeType === "string" && mimeType !== "") facts.push(`类型 ${mimeType}`);
  const what = facts.length === 0 ? "一张本机素材图" : `一张本机素材图（${facts.join("、")}）`;
  return noteOf(`${what}，${why}。ACP 的图片块要的是字节，不是素材 id`);
}

function noteOf(why: string): string {
  return `这一份内容这条流带不了：${why}`;
}

function unsendableNote(kind: string): string {
  return noteOf(
    `一块「${kind}」。它只该出现在出网那一刻的请求体里，历史与流里只有文字块与本机素材块` +
      `（要字节就按素材 id 去取）`,
  );
}

export interface AcpRawUpdate {
  readonly sessionUpdate: string;
}

export type AcpUpdate =
  | AcpMessageUpdate
  | AcpStateUpdate
  | AcpToolCallUpdate
  | AcpNoticeUpdate
  | AcpSessionInfoUpdate
  | AcpRawUpdate;

export async function acpFrameUpdatesOf(
  update: unknown,
  bytesOf: AssetBytesOf,
): Promise<AcpUpdate[] | undefined> {
  const message = await acpMessageUpdateOf(update, bytesOf);

  const calls = await acpToolCallUpdatesOf(update, (one) => acpContentOf(one, bytesOf));
  if (message !== undefined || calls.length > 0) {
    return [...(message === undefined ? [] : [message]), ...calls];
  }
  const state = acpStateUpdateOf(update);
  if (state !== undefined) return [state];
  return acpStandardUpdatesOf(update);
}

function kindOfSection(section: AgentNS.MessageContentSection): string {
  if (typeof section !== "object" || section === null) return "不是块的什么";
  const record = section as { type?: unknown };
  if (!("type" in record)) return "不认得的块";
  return typeof record.type === "string" ? record.type : "不认得的块";
}
