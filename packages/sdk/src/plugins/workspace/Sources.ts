import type { ModelDeclaration, Tool } from "@ai-zen/agents-core";

import type { Dimension, Permissions } from "../agents/Permissions.js";
import type { RecordUndo } from "../../app/scope.js";

export type DomainName = "assets" | "sessions" | "asyncTasks" | "schedules";

export interface Candidate {
  readonly name: string;
  readonly dimension: Dimension;

  readonly tool: Tool | (() => Tool);

  readonly requires?: DomainName;

  readonly requiresModelInput?: "image" | "file";

  readonly requiresImageModels?: boolean;
}

export type Candidates = readonly Candidate[];

export interface Source {
  readonly id: string;

  discover(cwd: string): Promise<void>;

  forget?(cwd: string): void;

  candidates(ctx: { cwd: string; model: ModelDeclaration }): Candidates;

  instantiate(ctx: {
    cwd: string;
    model: ModelDeclaration;

    allowed: Permissions;

    names: readonly string[];
  }): readonly Tool[];
}

export class Sources {
  private readonly registered: Source[] = [];

  constructor(private readonly record?: RecordUndo) {}

  register(source: Source): void {
    if (this.registered.some((known) => known.id === source.id)) {
      throw new Error(`duplicate source id: ${source.id}`);
    }
    this.registered.push(source);

    this.record?.(() => {
      const at = this.registered.lastIndexOf(source);
      if (at >= 0) this.registered.splice(at, 1);
    });
  }

  list(): readonly Source[] {
    return this.registered;
  }
}
