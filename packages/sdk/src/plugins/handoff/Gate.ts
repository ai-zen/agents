import type {
  Agent,
  AgentHooks,
  OuterLoopContext,
  ToolCallContext,
  ToolHookContext,
} from "@ai-zen/agents-core";
import { AgentNS } from "@ai-zen/agents-core";

import { BatchEditTool } from "../builtin-tools/BatchEditTool.js";
import { EditTool } from "../builtin-tools/EditTool.js";
import { resolveIn } from "../builtin-tools/resolve.js";
import { WriteTool } from "../builtin-tools/WriteTool.js";
import { isHandoffEntry } from "./Document.js";

const WRITE_TOOL = new WriteTool();

const WRITE_TOOLS = new Set<string>([new EditTool().name, new BatchEditTool().name]);

export type SelfHandoffOutcome = "written" | "interrupted" | "gone" | "missing";

export interface SelfHandoffWatch {
  readonly outcome: Promise<SelfHandoffOutcome>;
  readonly over: Promise<void>;
}

export class HandoffGate implements AgentHooks {
  private handoffPath?: string;

  private conclude?: (outcome: SelfHandoffOutcome) => void;

  private concludeRound?: () => void;

  private carrying = false;

  arm(handoffPath: string, cwd: string): SelfHandoffWatch {
    this.handoffPath = resolveIn(cwd, handoffPath);
    this.carrying = false;

    let settled = false;
    let ended = false;
    const outcome = new Promise<SelfHandoffOutcome>((resolve) => {
      this.conclude = (value) => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
    });
    const over = new Promise<void>((resolve) => {
      this.concludeRound = () => {
        if (ended) return;
        ended = true;
        resolve();
      };
    });
    return { outcome, over };
  }

  disarm(): void {
    this.conclude?.("missing");
    this.concludeRound?.();
    this.handoffPath = undefined;
    this.carrying = false;
    this.conclude = undefined;
    this.concludeRound = undefined;
  }

  get armed(): boolean {
    return this.handoffPath !== undefined;
  }

  onToolStart({ tool_call }: ToolHookContext): string | undefined {
    const handoffPath = this.handoffPath;
    if (handoffPath === undefined) return undefined;

    const name = tool_call.tool_call?.function?.name ?? "";

    if (name === WRITE_TOOL.name) {
      if (this.documentPathOf(tool_call) === handoffPath) return undefined;
      return `During the handoff round the only allowed write is the handoff document: ${handoffPath} (pass that path to ${WRITE_TOOL.name} exactly as given), start writing now.`;
    }

    if (WRITE_TOOLS.has(name)) {
      return `Modifying the workspace is not allowed during the handoff round (${name}): your only task is to write the handoff document to ${handoffPath}.`;
    }

    return undefined;
  }

  onToolEnd({ tool_call }: ToolHookContext): void {
    const handoffPath = this.handoffPath;
    if (handoffPath === undefined) return;
    if (this.documentPathOf(tool_call) !== handoffPath) return;
    const status = tool_call.result_message?.status;
    this.conclude?.(status === AgentNS.MessageStatus.Aborted ? "interrupted" : "written");
  }

  onOuterLoopStart({ entries }: OuterLoopContext): void {
    if (this.handoffPath === undefined) return;
    if (!entries.some((entry) => isHandoffEntry(entry))) return;
    this.carrying = true;
  }

  onOuterLoopEnd(): void {
    if (this.handoffPath === undefined || !this.carrying) return;
    this.carrying = false;
    this.conclude?.("missing");
    this.concludeRound?.();
  }

  onAbort(): void {
    if (this.handoffPath === undefined) return;
    this.conclude?.("interrupted");
  }

  onStop(): void {
    if (this.handoffPath === undefined) return;
    this.conclude?.("gone");
  }

  onKill(): void {
    this.onStop();
  }

  private documentPathOf(tool_call: ToolCallContext): string | undefined {
    if (tool_call.tool_call?.function?.name !== WRITE_TOOL.name) return undefined;
    const raw = tool_call.parsed_args?.path;
    if (typeof raw !== "string" || raw.trim() === "") return undefined;
    return resolveIn(tool_call.cwd, raw);
  }
}

export function sessionIdOf(agent: Agent | undefined): string | undefined {
  return agent?.session_id;
}
