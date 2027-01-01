import type { AgentNS } from "@ai-zen/agents-core";
import type { Log } from "../../app/ports.js";
import { passThrough, type Translator } from "../../app/translator/index.js";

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
import { recordOf } from "./record.js";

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
  t: Translator = passThrough,
): Promise<AcpMessageUpdate | undefined> {
  const record = recordOf(update);
  if (record === undefined) return undefined;
  const kind = record["sessionUpdate"];
  if (kind !== "user_message" && kind !== "agent_message") return undefined;
  const messageRecord = recordOf(record["message"]);
  if (messageRecord === undefined) return undefined;
  const role = messageRecord["role"];
  if (role === "tool" || role === "function") return undefined;
  const id = messageRecord["id"];
  if (typeof id !== "string" || id === "") return undefined;
  const source = recordOf(messageRecord["source"]);
  const pushed =
    kind === "user_message" &&
    source !== undefined &&
    typeof source["kind"] === "string" &&
    source["kind"] !== "user";
  const content = await acpContentOf(messageRecord as unknown as AgentNS.Message, bytesOf, t);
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

function acpChunkUpdateOf(update: unknown): AcpMessageChunkUpdate | undefined {
  const record = recordOf(update);
  if (record === undefined) return undefined;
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

const ACP_STATE_OF: Readonly<Record<AgentNS.AgentState, AcpForegroundState>> = {
  working: "running",
  pending: "running",
  idle: "idle",
};

export function acpStateOf(state: AgentNS.AgentState): AcpForegroundState {
  return ACP_STATE_OF[state];
}

export interface AcpStateUpdate {
  readonly sessionUpdate: "state_update";
  readonly state: AcpForegroundState;
  readonly stopReason?: string;
  readonly background?: readonly AcpBackgroundTerminal[];
  readonly error?: RpcErrorObject;
}

export function acpStateUpdateOf(update: unknown): AcpStateUpdate | undefined {
  const record = recordOf(update);
  if (record === undefined || record["sessionUpdate"] !== "state_update") return undefined;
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
  t: Translator = passThrough,
): Promise<AcpContentBlock[]> {
  const content = (message as { content?: unknown }).content;
  if (content === undefined) return [];
  if (typeof content === "string") return [{ type: "text", text: content }];
  if (!Array.isArray(content)) return [];
  const blocks: AcpContentBlock[] = [];

  for (const section of content) blocks.push(await acpBlockOf(section, bytesOf, t));
  return blocks;
}

async function acpBlockOf(
  section: AgentNS.MessageContentSection,
  bytesOf: AssetBytesOf,
  t: Translator,
): Promise<AcpContentBlock> {
  if (typeof section !== "object" || section === null) {
    return { type: "text", text: unsendableNote(section, t) };
  }
  const record = section as { type?: unknown };
  switch (record.type) {
    case "text": {
      const text = (section as { text?: unknown }).text;
      return typeof text === "string"
        ? { type: "text", text }
        : {
            type: "text",
            text: t(
              'This stream does not support this content: a "text" content block has no text',
            ),
          };
    }
    case "asset":
      return imageBlockOf(section, bytesOf, t);
    default:
      return { type: "text", text: unsendableNote(section, t) };
  }
}

async function imageBlockOf(
  section: unknown,
  bytesOf: AssetBytesOf,
  t: Translator,
): Promise<AcpContentBlock> {
  const record = section as Record<string, unknown>;
  const asset_id = record["asset_id"];
  if (typeof asset_id !== "string" || asset_id === "") {
    return { type: "text", text: assetNoteOf(record, "missing-id", t) };
  }
  const bytes = await bytesOf(asset_id);
  if (bytes === undefined) {
    return { type: "text", text: assetNoteOf(record, "missing-bytes", t) };
  }
  return { type: "image", data: bytes.base64, mimeType: bytes.mime, _meta: { asset_id } };
}

function assetNoteOf(
  section: Record<string, unknown>,
  reason: "missing-id" | "missing-bytes",
  t: Translator,
): string {
  const facts: string[] = [];
  const asset_id = section["asset_id"];
  if (typeof asset_id === "string" && asset_id !== "") {
    facts.push(t('asset id "{asset_id}"', { asset_id }));
  }
  const label = section["label"];
  if (typeof label === "string" && label !== "") {
    facts.push(t('name "{label}"', { label }));
  }
  const mime_type = section["mime_type"];
  if (typeof mime_type === "string" && mime_type !== "") {
    facts.push(t("type {mime_type}", { mime_type }));
  }
  const withFacts = facts.length > 0;
  const params = { facts: facts.join(t(", ")) };
  if (reason === "missing-id") {
    return withFacts
      ? t(
          "This stream does not support this content: a local asset image ({facts}), the content block has no usable asset id. An ACP image block needs bytes, not an asset id",
          params,
        )
      : t(
          "This stream does not support this content: a local asset image, the content block has no usable asset id. An ACP image block needs bytes, not an asset id",
        );
  }
  return withFacts
    ? t(
        "This stream does not support this content: a local asset image ({facts}), could not get the bytes of that asset (it was deleted, or that lookup failed). An ACP image block needs bytes, not an asset id",
        params,
      )
    : t(
        "This stream does not support this content: a local asset image, could not get the bytes of that asset (it was deleted, or that lookup failed). An ACP image block needs bytes, not an asset id",
      );
}

function unsendableNote(section: AgentNS.MessageContentSection, t: Translator): string {
  if (typeof section !== "object" || section === null) {
    return t(
      "This stream does not support this content: a value that is not a content block. It should only appear in the request body when sending; history and the stream contain only text blocks and local asset blocks (to get bytes, read them by asset id)",
    );
  }
  const record = section as { type?: unknown };
  if (!("type" in record) || typeof record.type !== "string") {
    return t(
      "This stream does not support this content: an unrecognized content block. It should only appear in the request body when sending; history and the stream contain only text blocks and local asset blocks (to get bytes, read them by asset id)",
    );
  }
  return t(
    'This stream does not support this content: a "{kind}" content block. It should only appear in the request body when sending; history and the stream contain only text blocks and local asset blocks (to get bytes, read them by asset id)',
    { kind: record.type },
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
  const record = recordOf(update);
  if (record === undefined) return undefined;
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
    const messageUpdate = await acpMessageUpdateOf(update, bytesOf, t);
    if (messageUpdate !== undefined) updates.push(messageUpdate);
    const calls = await acpToolCallUpdatesOf(update, (one) => acpContentOf(one, bytesOf, t));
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
