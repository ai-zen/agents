import type { App } from "../../app/App.js";
import { workspaceMissing } from "./errors.js";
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
          this.app.translator.t('Source "{source}" failed to discover "{cwd}": {why}; skipped', {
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
      throw workspaceMissing(
        this.id,
        this.app.translator.t,
        'Cannot load the capabilities of workspace "{workspace_id}": the store holds no such record',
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
