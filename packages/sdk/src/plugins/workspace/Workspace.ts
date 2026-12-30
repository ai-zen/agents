import type { App } from "../../app/App.js";
import { HostError } from "../../app/errors.js";
import { describe } from "../../app/document.js";
import { type Assembly, type AssemblyRequest, assemble } from "./Assembly.js";
import type { WorkspaceRow } from "./records.js";

export type WorkspaceDeps = Pick<
  App,
  "workspaces" | "sources" | "has" | "log" | "translator" | "models"
>;

export class Workspace {
  private discovered = false;

  constructor(
    private readonly app: WorkspaceDeps,
    readonly id: string,
  ) {}

  async row(): Promise<WorkspaceRow | undefined> {
    return await this.app.workspaces.row(this.id);
  }

  async discover(): Promise<void> {
    if (this.discovered) return;
    const row = await this.row();
    if (row === undefined) return;
    for (const source of this.app.sources.list()) {
      try {
        await source.discover(row.cwd);
      } catch (cause) {
        this.app.log.warn(
          this.app.translator.t("来源「{source}」未能发现「{cwd}」：{why}；已跳过", {
            source: source.id,
            cwd: row.cwd,
            why: describe(cause),
          }),
        );
      }
    }
    this.discovered = true;
  }

  forget(): void {
    this.discovered = false;
  }

  async assembly(request: AssemblyRequest): Promise<Assembly> {
    const row = await this.row();
    if (row === undefined) {
      throw new HostError(
        "workspace-missing",
        this.app.translator.t("无法加载项目「{workspace_id}」的能力：存储中没有该记录", {
          workspace_id: this.id,
        }),
        { entity: "workspace", workspace_id: this.id },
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
