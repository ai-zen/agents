import { generateMessageId } from "@ai-zen/agents-core";

export interface Clock {
  now(): number;
}

export const systemClock: Clock = { now: () => Date.now() };

export interface Ids {
  next(): string;
}

export const coreIds: Ids = { next: generateMessageId };

export interface Log {
  info(line: string): void;
  warn(line: string): void;
  error(line: string): void;
}

export type Fetch = typeof globalThis.fetch;

export const globalFetch: Fetch = globalThis.fetch;

const stderrLine = (line: string): void => {
  process.stderr.write(`${line}\n`);
};

export const stderrLog: Log = { info: stderrLine, warn: stderrLine, error: stderrLine };

export const SLOW_OP_MS = 1_000;

export function logIfSlow(log: Log, took: number, tell: () => string): void {
  if (took >= SLOW_OP_MS) log.info(tell());
}
