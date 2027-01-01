import { join } from "node:path";

import { AgentNS } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import { HostError } from "../../app/errors.js";
import type { Translator } from "../../app/translator/index.js";
import { discoverSkills } from "../skills/discover.js";
import { skillDirs } from "../skills/SkillSource.js";
import type { SessionRow } from "../session/records.js";
import type { Store } from "../../store/Store.js";

export type HandoffMode = "self" | "summary";

export const MIN_HANDOFF_BYTES = 400;

export const HANDOFF_SOURCE_LABEL = "handoff";

export function isHandoffEntry(entry: AgentNS.InboxEntry): boolean {
  if (entry.content === undefined) return false;
  const source = entry.source;
  return source.kind === "system" && source.label === HANDOFF_SOURCE_LABEL;
}

export const HANDOFF_DOCUMENT_NOTICE_CODE = "handoff-document";

export const HANDOFF_FAILED_NOTICE_CODE = "handoff-failed";

export const HANDOFF_CANCELLED_NOTICE_CODE = "handoff-cancelled";

const HANDOFF_SKILL_ID = "handoff";

const FALLBACK_HANDOFF_TEMPLATE = [
  "# Handoff Document",
  "",
  "Stop work immediately: implement no further features, do not continue unfinished tasks, and do not ask the user questions.",
  "Your only task is: verify the actual current state → write the handoff document to the path given by the handoff parameters.",
  "",
  "## 💬 Conversation Breakpoint",
  "## 🎯 Task Goal",
  "## 📊 Current State",
  "## ✅ Completed",
  "## 📋 Not Completed",
  "## 🧠 Key Decisions",
  "## ⚠️ Constraints and Preferences",
  "## 📁 File Index",
  "## 🔔 First Step for the Next Agent",
  "",
  'For anything you cannot verify, write "⚠️ Unverified"; speculation is forbidden.',
].join("\n");

export type TemplateDeps = Pick<App, "sessions" | "store" | "paths" | "log" | "translator">;

export async function handoffTemplateOf(app: TemplateDeps, session_id: string): Promise<string> {
  const row: SessionRow | undefined = await app.sessions.row(session_id);
  const cwd =
    row === undefined ? undefined : (await app.store.workspaces.get(row.workspace_id))?.cwd;
  if (cwd === undefined) return FALLBACK_HANDOFF_TEMPLATE;
  const skills = await discoverSkills(skillDirs(cwd, app.paths), app.log, app.translator.t);
  return skills.find((one) => one.id === HANDOFF_SKILL_ID)?.content ?? FALLBACK_HANDOFF_TEMPLATE;
}

export function createHandoffFileName(date: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  const stamp =
    `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}` +
    `-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`;
  return `${stamp}.md`;
}

export function createHandoffInstruction(params: {
  readonly skillContent: string;
  readonly handoffPath: string;

  readonly toolsAvailable: boolean;
}): string {
  const { skillContent, handoffPath, toolsAvailable } = params;
  const tail = toolsAvailable
    ? [
        "Start writing now: use the write tool to put the complete document at the path given above (use the path exactly as given, do not rename it and do not move it to another directory).",
        "After writing, read it back once with the read tool to confirm it is complete, then reply with a single confirmation of no more than 40 words, **do not restate the document content**.",
      ]
    : [
        "Output the complete document body directly: no explanations, do not wrap it in a code block, the caller will persist it to disk itself.",
      ];

  return [
    "You are now to write a task handoff document for this session. The following handoff rules are mandatory.",
    "",
    "---",
    "",
    skillContent.trim(),
    "",
    "---",
    "",
    "## Handoff parameters",
    `- Handoff document absolute path: ${handoffPath}`,
    `- Tools available: ${
      toolsAvailable
        ? "yes (read / exec, etc., use them to verify the actual state)"
        : "no (you cannot inspect the disk, so for any state information always write '⚠️ Unverified', never speculate)"
    }`,
    "",
    ...tail,
  ].join("\n");
}

export function serializeMessages(messages: readonly AgentNS.Message[]): string {
  return messages
    .map((message) => {
      const role = message.role ?? "unknown";
      const content =
        typeof message.content === "string" ? message.content : JSON.stringify(message.content);
      return `[${role}]: ${content}`;
    })
    .join("\n\n");
}

export async function handoffDir(store: Store, row: SessionRow, t: Translator): Promise<string> {
  const workspace = await store.workspaces.get(row.workspace_id);
  if (workspace === undefined) {
    throw new HostError(
      "workspace-missing",
      t(
        'Cannot write a handoff document for session "{session_id}": the session points at workspace "{workspace_id}", and that workspace no longer exists',
        { session_id: row.id, workspace_id: row.workspace_id },
      ),
      { entity: "workspace", workspace_id: row.workspace_id, session_id: row.id },
    );
  }
  return join(workspace.cwd, ".ai-zen", "handoffs");
}

export class HandoffNotWrittenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HandoffNotWrittenError";
  }
}

export class HandoffGoneError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HandoffGoneError";
  }
}

export class HandoffCancelledError extends Error {
  constructor() {
    super("Handoff cancelled");
    this.name = "HandoffCancelledError";
  }
}

export class HandoffInterruptedError extends Error {
  constructor(t: Translator) {
    super(t("this round was aborted"));
    this.name = "HandoffInterruptedError";
  }
}
