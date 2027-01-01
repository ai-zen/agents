import type { AgentHooks } from "@ai-zen/agents-core";

import type { RecordUndo } from "./scope.js";

export type StageName =
  | "start"
  | "inboxOutputPaused"
  | "inboxOutputResumed"
  | "inboxInputPaused"
  | "inboxInputResumed"
  | "abort"
  | "idle"
  | "stop"
  | "kill"
  | "outerLoopStart"
  | "outerLoopEnd"
  | "innerLoopStart"
  | "innerLoopEnd"
  | "toolStart"
  | "unknownTool"
  | "toolEnd";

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

      hooks[STAGE_HOOKS[stage]] = (ctx?: unknown) =>
        runChain(chain, 0, ctx as StageContext<StageName>);
    }
    return hooks as AgentHooks;
  }
}

const STAGE_HOOKS: Readonly<Record<StageName, keyof AgentHooks>> = {
  start: "onStart",
  inboxOutputPaused: "onInboxOutputPaused",
  inboxOutputResumed: "onInboxOutputResumed",
  inboxInputPaused: "onInboxInputPaused",
  inboxInputResumed: "onInboxInputResumed",
  abort: "onAbort",
  idle: "onIdle",
  stop: "onStop",
  kill: "onKill",
  outerLoopStart: "onOuterLoopStart",
  outerLoopEnd: "onOuterLoopEnd",
  innerLoopStart: "onInnerLoopStart",
  innerLoopEnd: "onInnerLoopEnd",
  toolStart: "onToolStart",
  unknownTool: "onUnknownTool",
  toolEnd: "onToolEnd",
};

function runChain(
  chain: readonly Middleware[],
  index: number,
  input: StageContext<StageName>,
): Promise<string | void> {
  const middleware = chain[index];
  if (middleware === undefined) return Promise.resolve(undefined);
  return middleware(input, () => runChain(chain, index + 1, input));
}
