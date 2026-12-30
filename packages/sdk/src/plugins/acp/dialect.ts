import type { AgentNS } from "@ai-zen/agents-core";
import type { Log } from "../../app/ports.js";
import type { Translator } from "../../app/translator/index.js";

import { rpcErrorOf, type RpcErrorObject } from "./failures.js";
import {
  acpStandardUpdatesOf,
  type AcpNoticeUpdate,
  type AcpSessionInfoUpdate,
} from "./notices.js";
import {
  AsyncTerminals,
  finishedTaskOf,
  type AcpBackgroundTerminal,
  type AcpForegroundState,
  type AcpRunningTask,
  type AcpTerminalChange,
} from "./terminals.js";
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
  const messageRecord = message as Record<string, unknown>;
  const role = messageRecord["role"];
  if (role === "tool" || role === "function") return undefined;
  const id = messageRecord["id"];
  if (typeof id !== "string" || id === "") return undefined;
  const source = messageRecord["source"];
  const pushed =
    kind === "user_message" &&
    typeof source === "object" &&
    source !== null &&
    typeof (source as { kind?: unknown }).kind === "string" &&
    (source as { kind: string }).kind !== "user";
  const content = await acpContentOf(message as AgentNS.Message, bytesOf);
  if (content.length === 0) return undefined;
  return {
    sessionUpdate: pushed ? "agent_message" : kind,
    messageId: id,
    content,
  };
}

export interface AcpMessageChunkUpdate {
  readonly sessionUpdate: "agent_message_chunk" | "agent_thought_chunk";
  readonly messageId: string;
  readonly content: { readonly type: "text"; readonly text: string };
}

export function acpChunkUpdateOf(update: unknown): AcpMessageChunkUpdate | undefined {
  if (typeof update !== "object" || update === null) return undefined;
  const record = update as Record<string, unknown>;
  const kind = record["sessionUpdate"];
  if (kind !== "agent_message_chunk" && kind !== "agent_thought_chunk") return undefined;
  const messageId = record["message_id"];
  if (typeof messageId !== "string" || messageId === "") return undefined;
  const content = record["content"];
  const text =
    typeof content === "object" &&
    content !== null &&
    (content as { type?: unknown }).type === "text" &&
    typeof (content as { text?: unknown }).text === "string"
      ? (content as { text: string }).text
      : typeof record["text"] === "string"
        ? record["text"]
        : undefined;
  if (text === undefined) return undefined;
  return { sessionUpdate: kind, messageId, content: { type: "text", text } };
}

export type AcpStateName = AcpForegroundState;

const ACP_STATE_OF: Readonly<Record<AgentNS.AgentState, AcpStateName>> = {
  working: "running",
  pending: "running",
  idle: "idle",
};

export function acpStateOf(state: AgentNS.AgentState): AcpStateName {
  return ACP_STATE_OF[state];
}

export interface AcpStateUpdate {
  readonly sessionUpdate: "state_update";
  readonly state: AcpStateName;
  readonly stopReason?: string;
  readonly background?: readonly AcpBackgroundTerminal[];
  readonly error?: RpcErrorObject;
}

export function acpStateUpdateOf(update: unknown): AcpStateUpdate | undefined {
  if (typeof update !== "object" || update === null) return undefined;
  const record = update as Record<string, unknown>;
  if (record["sessionUpdate"] !== "state_update") return undefined;
  const state = record["state"];
  if (state !== "working" && state !== "pending" && state !== "idle" && state !== "unknown") {
    return undefined;
  }
  const stopReason = record["stopReason"];
  const error = rpcErrorIn(record["error"]);
  return {
    sessionUpdate: "state_update",
    state: state === "unknown" ? "unknown" : acpStateOf(state),
    ...(typeof stopReason === "string" ? { stopReason } : {}),
    ...(error === undefined ? {} : { error }),
  };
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
    case "asset":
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

export type AcpUpdate =
  | AcpMessageUpdate
  | AcpMessageChunkUpdate
  | AcpStateUpdate
  | AcpTerminalChange
  | AcpToolCallUpdate
  | AcpNoticeUpdate
  | AcpSessionInfoUpdate;

export interface AcpFrameContext {
  readonly session_id: string;
  readonly terminals: AsyncTerminals;
}

export async function acpFrameUpdatesOf(
  update: unknown,
  bytesOf: AssetBytesOf,
  t: Translator,
  log: Log,
  context?: AcpFrameContext,
): Promise<AcpUpdate[] | undefined> {
  if (typeof update !== "object" || update === null) return undefined;
  const record = update as Record<string, unknown>;
  const kind = record["sessionUpdate"];

  if (kind === "agent_message_chunk" || kind === "agent_thought_chunk") {
    const chunk = acpChunkUpdateOf(update);
    return chunk === undefined ? [] : [chunk];
  }

  if (kind === "state_update") {
    const state = acpStateUpdateOf(update);
    if (state === undefined) return [];
    if (context === undefined) return [state];
    context.terminals.noteForeground(context.session_id, state.state);
    return [{ ...state, background: context.terminals.background(context.session_id) }];
  }

  if (kind === "user_message" || kind === "agent_message") {
    const updates: AcpUpdate[] = [];
    if (kind === "user_message" && context !== undefined) {
      const message = record["message"];
      const finished =
        typeof message === "object" && message !== null
          ? finishedTaskOf(message as AgentNS.Message)
          : undefined;
      if (finished !== undefined)
        updates.push(...context.terminals.finish(context.session_id, finished));
    }
    const messageUpdate = await acpMessageUpdateOf(update, bytesOf);
    if (messageUpdate !== undefined) updates.push(messageUpdate);
    const calls = await acpToolCallUpdatesOf(update, (one) => acpContentOf(one, bytesOf));
    updates.push(...calls);
    return updates;
  }

  if (kind === "_async_tasks") {
    if (context === undefined) return [];
    const tasks = runningTasksOf(record["tasks"]);
    return tasks === undefined ? [] : context.terminals.tasks(context.session_id, tasks);
  }

  if (kind === "subagent_update") return [record as unknown as AcpUpdate];
  if (kind === "_notice" || kind === "_session") return acpStandardUpdatesOf(update, t, log);
  return [];
}

function runningTasksOf(value: unknown): AcpRunningTask[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const tasks: AcpRunningTask[] = [];
  for (const one of value) {
    if (typeof one !== "object" || one === null) continue;
    const task_id = (one as { task_id?: unknown }).task_id;
    if (typeof task_id !== "string" || task_id === "") continue;
    const command = (one as { command?: unknown }).command;
    tasks.push({
      task_id,
      ...(typeof command === "string" ? { command } : {}),
    });
  }
  return tasks;
}

function kindOfSection(section: AgentNS.MessageContentSection): string {
  if (typeof section !== "object" || section === null) return "不是内容块";
  const record = section as { type?: unknown };
  if (!("type" in record)) return "无法识别的内容块";
  return typeof record.type === "string" ? record.type : "无法识别的内容块";
}
