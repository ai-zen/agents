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

export interface InstantiateContext {
  readonly cwd: string;
  readonly model: ModelDeclaration;
  readonly allowed: Permissions;
  readonly names: readonly string[];
}

export function pickTools(list: readonly Tool[], names: readonly string[]): readonly Tool[] {
  const byName = new Map(list.map((tool) => [tool.name, tool]));
  const chosen: Tool[] = [];
  for (const name of names) {
    const tool = byName.get(name);
    if (tool !== undefined) chosen.push(tool);
  }
  return chosen;
}

export interface StaticToolSourceOptions<D> {
  readonly id: string;
  readonly requires?: DomainName;
  readonly create: (app: D) => readonly Tool[];
  readonly extra?: (tool: Tool) => Partial<Candidate>;
}

export function staticToolSource<D>(options: StaticToolSourceOptions<D>, app: D): Source {
  return new StaticToolSource(options, app);
}

class StaticToolSource<D> implements Source {
  readonly id: string;
  private instances: readonly Tool[] | undefined;

  constructor(
    private readonly options: StaticToolSourceOptions<D>,
    private readonly app: D,
  ) {
    this.id = options.id;
  }

  async discover(): Promise<void> {}

  candidates(): Candidates {
    return this.list.map((tool) => ({
      name: tool.name,
      dimension: "tools",
      tool,
      ...(this.options.requires === undefined ? {} : { requires: this.options.requires }),
      ...(this.options.extra?.(tool) ?? {}),
    }));
  }

  instantiate(ctx: { readonly names: readonly string[] }): readonly Tool[] {
    return pickTools(this.list, ctx.names);
  }

  private get list(): readonly Tool[] {
    this.instances ??= this.options.create(this.app);
    return this.instances;
  }
}

export interface Source {
  readonly id: string;

  discover(cwd: string): Promise<void>;

  forget?(cwd: string): void;

  candidates(ctx: { cwd: string; model: ModelDeclaration }): Candidates;

  instantiate(ctx: InstantiateContext): readonly Tool[];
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
