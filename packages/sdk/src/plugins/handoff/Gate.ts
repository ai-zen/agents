import type {
  Agent,
  AgentHooks,
  OuterLoopContext,
  ToolCallContext,
  ToolHookContext,
} from "@ai-zen/agents-core";
import { AgentNS } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";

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

  onToolStart({ toolCall }: ToolHookContext): string | undefined {
    const handoffPath = this.handoffPath;
    if (handoffPath === undefined) return undefined;

    const name = toolCall.tool_call?.function?.name ?? "";

    if (name === WRITE_TOOL.name) {
      if (this.documentPathOf(toolCall) === handoffPath) return undefined;
      return `During the handoff round the only allowed write is the handoff document: ${handoffPath} (pass that path to ${WRITE_TOOL.name} exactly as given), start writing now.`;
    }

    if (WRITE_TOOLS.has(name)) {
      return `Modifying the workspace is not allowed during the handoff round (${name}): your only task is to write the handoff document to ${handoffPath}.`;
    }

    return undefined;
  }

  onToolEnd({ toolCall }: ToolHookContext): void {
    const handoffPath = this.handoffPath;
    if (handoffPath === undefined) return;
    if (this.documentPathOf(toolCall) !== handoffPath) return;
    const status = toolCall.resultMessage?.status;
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

  private documentPathOf(toolCall: ToolCallContext): string | undefined {
    if (toolCall.tool_call?.function?.name !== WRITE_TOOL.name) return undefined;
    const raw = toolCall.parsedArgs?.path;
    if (typeof raw !== "string" || raw.trim() === "") return undefined;
    return resolveIn(toolCall.cwd, raw);
  }
}

export interface HandoffGates {
  arm(sessionId: string, handoffPath: string, cwd: string): SelfHandoffWatch;

  disarm(sessionId: string): void;
}

export function gatesOf(app: Pick<App, "module">): HandoffGates {
  const service = app.module<HandoffGates>("handoff");
  if (service === undefined) {
    throw new Error(
      "根上没有 handoff 模块：交接所需的服务未加载（交接模块可能未安装）。" +
        "`Document` 只应由该插件注册的调用路径使用",
    );
  }
  return service;
}

export function sessionIdOf(agent: Agent | undefined): string | undefined {
  return agent?.sessionId;
}
