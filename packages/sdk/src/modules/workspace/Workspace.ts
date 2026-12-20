import type { ModelDeclaration } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import type { Permissions } from "../definition/Permissions.js";
import { HostError } from "../../app/errors.js";
import { describe } from "../../app/document.js";
import { type Assembly, type AssemblyShape, assemble } from "./Assembly.js";
import type { WorkspaceRow } from "./records.js";

export type WorkspaceDeps = Pick<App, "workspaces" | "sources" | "has" | "log">;

export interface WorkspaceAssemblyRequest {
  readonly model: ModelDeclaration;
  readonly permissions: Permissions;
  readonly shape: AssemblyShape;
}

export class Workspace {
  private discovered = false;

  constructor(
    private readonly app: WorkspaceDeps,
    readonly id: string,
  ) {}

  row(): WorkspaceRow | undefined {
    return this.app.workspaces.row(this.id);
  }

  async discover(): Promise<void> {
    if (this.discovered) return;
    const row = this.row();
    if (row === undefined) return;
    for (const source of this.app.sources.list()) {
      try {
        await source.discover(row.cwd);
      } catch (cause) {
        this.app.log.warn(
          `Source "${source.id}" failed to discover "${row.cwd}": ${describe(cause)}; skipped`,
        );
      }
    }
    this.discovered = true;
  }

  forget(): void {
    this.discovered = false;
  }

  assembly(request: WorkspaceAssemblyRequest): Assembly {
    const row = this.row();
    if (row === undefined) {
      throw new HostError(
        "not-found",
        "workspace-missing",
        `无法加载项目「${this.id}」的能力：存储中没有该记录`,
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
