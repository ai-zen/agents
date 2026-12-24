import type { Tool } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import type { Candidates, Source } from "../workspace/Sources.js";
import { createPeerSessionTools } from "./peerSessionTools.js";

export type PeerSessionDeps = Pick<App, "sessions" | "agents" | "models">;

export function peerSessionSource(app: PeerSessionDeps): Source {
  return new PeerSessionSource(app);
}

class PeerSessionSource implements Source {
  readonly id = "peer-sessions";
  private instances: readonly Tool[] | undefined;

  constructor(private readonly app: PeerSessionDeps) {}

  async discover(): Promise<void> {}

  candidates(): Candidates {
    return this.list.map((tool) => ({
      name: tool.name,
      dimension: "tools",
      tool,
      requires: "sessions",
    }));
  }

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
    this.instances ??= createPeerSessionTools(this.app);
    return this.instances;
  }
}
