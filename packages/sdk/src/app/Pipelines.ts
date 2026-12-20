import type { AgentHooks } from "@ai-zen/agents-core";

import type { RecordUndo } from "./scope.js";

export type StageName = {
  [K in keyof AgentHooks]: K extends `on${infer Rest}` ? Uncapitalize<Rest> : K;
}[keyof AgentHooks];

export type StageContext<K extends StageName> =
  NonNullable<AgentHooks[`on${Capitalize<K & string>}` & keyof AgentHooks]> extends (
    ctx: infer C,
    ...rest: never[]
  ) => unknown
    ? C
    : never;

export type Middleware<K extends StageName = StageName> = (
  input: StageContext<K>,
  next: () => Promise<string | void>,
) => Promise<string | void>;

export class Pipelines {
  private readonly chains = new Map<StageName, Middleware[]>();

  constructor(private readonly record?: RecordUndo) {}

  use<K extends StageName>(stage: K, middleware: Middleware<K>): void {
    const one = middleware as Middleware;
    let chain = this.chains.get(stage);
    if (chain === undefined) {
      chain = [];
      this.chains.set(stage, chain);
    }
    chain.push(one);

    const inChain = chain;
    this.record?.(() => {
      const at = inChain.lastIndexOf(one);
      if (at >= 0) inChain.splice(at, 1);
      if (inChain.length === 0) this.chains.delete(stage);
    });
  }

  of<K extends StageName>(stage: K): readonly Middleware<K>[] {
    const chain = this.chains.get(stage);
    if (chain === undefined) return [];
    return [...chain] as readonly Middleware<K>[];
  }

  hooks(): AgentHooks {
    const hooks: Record<string, (ctx?: unknown) => Promise<unknown>> = {};
    for (const [stage, registered] of this.chains) {
      const chain = [...registered];

      hooks[hookNameOf(stage)] = (ctx?: unknown) => runChain(chain, 0, ctx as StageContext<StageName>);
    }
    return hooks as AgentHooks;
  }
}

function hookNameOf(stage: StageName): string {
  const name = String(stage);
  return `on${name.charAt(0).toUpperCase()}${name.slice(1)}`;
}

function runChain(
  chain: readonly Middleware[],
  index: number,
  input: StageContext<StageName>,
): Promise<string | void> {
  const middleware = chain[index];
  if (middleware === undefined) return Promise.resolve(undefined);
  return middleware(input, () => runChain(chain, index + 1, input));
}
