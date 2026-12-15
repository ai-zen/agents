/**
 * `builtin` 来源：内置工具无条件登记，能不能用由装配那三道筛说。
 *
 * 一个类一份实例：这些工具没有按目录的状态，目录每次调用现取（`ToolCallContext.cwd`），
 * 所以一台宿主上一份实例就够，几个项目并行也不会串。
 * 这里会出什么错：在 `candidates` 里现造工具，一次装配会把没放行的那几个也造一遍；
 * 或者把配置值抄进实例（上限在构造时读一次），配置改了之后工具还在按旧数走。
 */
import type { Tool } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import type { Candidates, Source } from "../../workspace/Sources.js";
import { BatchEditTool } from "./BatchEditTool.js";
import { CopyTool } from "./CopyTool.js";
import { CwdTool } from "./CwdTool.js";
import { DownloadFileTool } from "./DownloadFileTool.js";
import { EditTool } from "./EditTool.js";
import { ExecTool } from "./ExecTool.js";
import { ExistTool } from "./ExistTool.js";
import { FindTextTool } from "./FindTextTool.js";
import { GenerateImageTool } from "./GenerateImageTool.js";
import { GlobTool } from "./GlobTool.js";
import { InspectFileTool } from "./InspectFileTool.js";
import { LsTool } from "./LsTool.js";
import { MkdirTool } from "./MkdirTool.js";
import { ReadTool } from "./ReadTool.js";
import { RenameTool } from "./RenameTool.js";
import { RmTool } from "./RmTool.js";
import { SleepTool } from "./SleepTool.js";
import { SpawnTool } from "./SpawnTool.js";
import { ViewImageTool } from "./ViewImageTool.js";
import { WriteTool } from "./WriteTool.js";

/** 内置工具从根上拿的那几格：输出上限、"看图" 要落进去的素材域、以及造名字时用的时钟 */
export type ToolDeps = Pick<App, "config" | "settings" | "assets" | "images" | "clock" | "fetch">;

/** 注册表：这里的顺序就是它们出现在模型面前的那个次序（末两把与旧版同一顺序） */
const TOOL_CLASSES: readonly (new (deps: ToolDeps) => Tool)[] = [
  CwdTool,
  ReadTool,
  InspectFileTool,
  WriteTool,
  ExecTool,
  MkdirTool,
  RmTool,
  GlobTool,
  LsTool,
  ExistTool,
  FindTextTool,
  DownloadFileTool,
  RenameTool,
  CopyTool,
  BatchEditTool,
  EditTool,
  SpawnTool,
  SleepTool,
  ViewImageTool,
  GenerateImageTool,
];

/** 一台宿主一份：来源按目录登记一次，实例在第一次被问到候选时才造 */
export function builtinSource(app: ToolDeps): Source {
  return new BuiltinSource(app);
}

class BuiltinSource implements Source {
  readonly id = "builtin";
  private instances: readonly Tool[] | undefined;

  constructor(private readonly app: ToolDeps) {}

  /** 这一批是静态的：不连服务器、不读目录，发现这一步没有事可做 */
  async discover(): Promise<void> {}

  /**
   * 候选：这一档一把把全报上去，**一把都不在这里滤**（`TRD.md` §5.2 的两条判据 ——
   * `requires` 与 `requiresModelInput` —— 都由装配那一道筛问，见 `workspace/Assembly.ts`）。
   *
   * 这里曾经有过第三道：`available?: (deps) => boolean`，只有 `generate_image` 用，判「有没有默认图片
   * 模型」。它把 §5.2 的两条判据变成三处来源 —— 工具自己声明两格、来源这里再判一格，而两边判的是
   * 同一件事的两个近似值（那边看有没有模型、这里看有没有默认），于是「配了模型没设默认」的宿主上
   * 那把工具凭空消失。`generate_image` 现在声明 `requires: "images"`，由根上那一格说不说话。
   */
  candidates(): Candidates {
    return this.list.map((tool) => ({ name: tool.name, dimension: "tools", tool }));
  }

  /** 只造过了三道筛的那几个，按 `names` 的次序交回 */
  instantiate(ctx: { readonly names: readonly string[] }): readonly Tool[] {
    const byName = new Map(this.list.map((tool) => [tool.name, tool]));
    const chosen: Tool[] = [];
    for (const name of ctx.names) {
      const tool = byName.get(name);
      if (tool !== undefined) chosen.push(tool);
    }
    return chosen;
  }

  private get list(): readonly Tool[] {
    this.instances ??= TOOL_CLASSES.map((Cls) => new Cls(this.app));
    return this.instances;
  }
}
