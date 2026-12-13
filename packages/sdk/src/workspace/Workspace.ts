/**
 * 一个目录的活物：这个目录发现过没有，以及从它这儿按一份定义装一次能力。
 *
 * 发现按目录一次：各来源的异步准备在 `discover` 里跑完，之后 `assembly` 才是同步的。
 * 这一笔只有「第一次发现」；刷新是另一条（`workspace.reload` → `reload.ts`）。刷新要的是「此刻盘上
 * 有什么」，与「这个活物发现过没有」是两件事 —— 两条路只在 `forget` 那一格上对接：那一格由刷新调，
 * 装配与 `open` 都不调。
 * 这里会出什么错：每个会话各发现一遍，同一个目录的目录扫描与连接就跟着会话数翻倍。
 */
import type { ModelDeclaration } from "@ai-zen/agents-core";

import type { App } from "../app/App.js";
import type { Permissions } from "../definition/Permissions.js";
import { HostError } from "../shared/hostError.js";
import { describe } from "../shared/document.js";
import { type Assembly, type AssemblyShape, assemble } from "./Assembly.js";
import type { WorkspaceRow } from "./records.js";

export type WorkspaceDeps = Pick<App, "workspaces" | "sources" | "has">;

/** 一处目录装一次要什么 */
export interface WorkspaceAssemblyRequest {
  readonly model: ModelDeclaration;
  readonly permissions: Permissions;
  readonly shape: AssemblyShape;
}

export class Workspace {
  /** 这个目录发现过没有：第一次要它的时候跑一遍，之后不再跑 */
  private discovered = false;

  constructor(
    private readonly app: WorkspaceDeps,
    readonly id: string,
  ) {}

  /** 行每次现取，不存第二份 */
  row(): WorkspaceRow | undefined {
    return this.app.workspaces.row(this.id);
  }

  /**
   * 发现：每个来源各自去连、去读目录。跑完之后 `assembly` 才拿得到它们的候选。
   * 第二次调用什么都不做 —— 这一笔不做刷新。
   * 一个来源抛错时只跳过它：坏掉的往往是一个可选的来源（用户工具目录里某个文件的顶层就抛），
   * 其余来源照跑 —— 否则这一段会话唤醒不了，连内置工具都跟着一起没了。整趟不算白跑：
   * 跳过的那个来源这一趟没有候选，下一次唤醒还会再问它一次。
   */
  async discover(): Promise<void> {
    if (this.discovered) return;
    const row = this.row();
    if (row === undefined) return;
    for (const source of this.app.sources.list()) {
      try {
        await source.discover(row.cwd);
      } catch (cause) {
        process.stderr.write(
          `Source "${source.id}" failed to discover "${row.cwd}": ${describe(cause)}; skipped\n`,
        );
      }
    }
    this.discovered = true;
  }

  /**
   * 忘掉「这个目录发现过」这件事：下一次 `discover()` 会重跑一遍来源的发现。
   *
   * 只有 `workspace.reload` 调它（那一处自己在忘掉之后跑一遍来源的发现）。装配那一侧不调，
   * `Workspaces.open` 也不调 —— 所以「一个项目只发现一次」对常见路径仍然成立。
   * 清掉之后不是「没发现过」而是「可以再发现一次」：来源那边已经由 `Source.forget` 一并忘了。
   */
  forget(): void {
    this.discovered = false;
  }

  /**
   * 装一次：每次现算，不缓存、不持有、不跨会话共用。
   * 这里会出什么错：把结果存成字段，下一个会话拿到的是上一个会话那一刻的名单 ——
   * 装了什么与声明了什么从此对不上。
   */
  assembly(request: WorkspaceAssemblyRequest): Assembly {
    const row = this.row();
    if (row === undefined) {
      throw new HostError(
        "not-found",
        "workspace-missing",
        `装不了项目「${this.id}」的能力：库上没有这一行`,
        { entity: "workspace", workspaceId: this.id },
      );
    }
    return assemble(this.app, {
      cwd: row.cwd,
      model: request.model,
      permissions: request.permissions,
      shape: request.shape,
    });
  }
}
