import type { AgentNS } from "@ai-zen/agents-core";
import type { Log } from "../../app/ports.js";
import type { Translator } from "../../app/translator/index.js";

import { rpcErrorOf, type RpcErrorObject } from "./failures.js";
import {
  acpStandardUpdatesOf,
  type AcpNoticeUpdate,
  type AcpSessionInfoUpdate,
} from "./notices.js";
import { acpToolCallUpdatesOf, type AcpToolCallUpdate } from "./tools.js";

export type AcpContentBlock =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string; _meta: { asset_id: string } };

export type AssetBytesOf = (
  asset_id: string,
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

export type AcpStateName = "running" | "idle" | "_pending";

const ACP_STATE_OF: Readonly<Record<AgentNS.AgentState, AcpStateName>> = {
  working: "running",
  pending: "_pending",
  idle: "idle",
};

export function acpStateOf(state: AgentNS.AgentState): AcpStateName {
  return ACP_STATE_OF[state];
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
  const state = record["state"];
  if (state === "working" || state === "pending" || state === "idle") {
    const onAcp = acpStateOf(state);
    if (onAcp !== state) {
      folded["state"] = onAcp;
      changed = true;
    }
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
        : { type: "text", text: noteOf("一个「text」内容块，没有文字内容") };
    }
    case "image":
      return imageBlockOf(section, bytesOf);
    default:
      return { type: "text", text: unsendableNote(kindOfSection(section)) };
  }
}

async function imageBlockOf(section: unknown, bytesOf: AssetBytesOf): Promise<AcpContentBlock> {
  const record = section as Record<string, unknown>;
  const asset_id = record["asset_id"];
  if (typeof asset_id !== "string" || asset_id === "") {
    return { type: "text", text: assetNoteOf(record, "该内容块没有可用的素材 id") };
  }
  const bytes = await bytesOf(asset_id);
  if (bytes === undefined) {
    return {
      type: "text",
      text: assetNoteOf(record, "无法取得该素材的字节（素材已被删除，或该次查询失败）"),
    };
  }
  return { type: "image", data: bytes.base64, mimeType: bytes.mime, _meta: { asset_id } };
}

function assetNoteOf(section: Record<string, unknown>, why: string): string {
  const facts: string[] = [];
  const asset_id = section["asset_id"];
  if (typeof asset_id === "string" && asset_id !== "") facts.push(`素材 id「${asset_id}」`);
  const label = section["label"];
  if (typeof label === "string" && label !== "") facts.push(`名字「${label}」`);
  const mime_type = section["mime_type"];
  if (typeof mime_type === "string" && mime_type !== "") facts.push(`类型 ${mime_type}`);
  const what = facts.length === 0 ? "一张本机素材图" : `一张本机素材图（${facts.join("、")}）`;
  return noteOf(`${what}，${why}。ACP 图片块需要的是字节，不是素材 id`);
}

function noteOf(why: string): string {
  return `当前流不支持该内容：${why}`;
}

function unsendableNote(kind: string): string {
  return noteOf(
    `一个「${kind}」内容块。它只应出现在发送时的请求体中；历史与流中只包含文字块和本机素材块` +
      `（获取字节请按素材 id 读取）`,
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
  t: Translator,
  log: Log,
): Promise<AcpUpdate[] | undefined> {
  const message = await acpMessageUpdateOf(update, bytesOf);

  const calls = await acpToolCallUpdatesOf(update, (one) => acpContentOf(one, bytesOf));
  if (message !== undefined || calls.length > 0) {
    return [...(message === undefined ? [] : [message]), ...calls];
  }
  const state = acpStateUpdateOf(update);
  if (state !== undefined) return [state];
  return acpStandardUpdatesOf(update, t, log);
}

function kindOfSection(section: AgentNS.MessageContentSection): string {
  if (typeof section !== "object" || section === null) return "不是内容块";
  const record = section as { type?: unknown };
  if (!("type" in record)) return "无法识别的内容块";
  return typeof record.type === "string" ? record.type : "无法识别的内容块";
}
