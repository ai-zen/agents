import type { Paths } from "@ai-zen/agents-sdk";
import type { LocalHostLookup } from "@ai-zen/agents-sdk/server-client";

export function describe(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

export function refused<T extends { readonly ok: boolean }>(
  sentence: string,
): Extract<T, { readonly ok: false }> {
  return { ok: false, sentence } as unknown as Extract<T, { readonly ok: false }>;
}

export type LocalHostProblem =
  | { readonly kind: "unreadable"; readonly why: string }
  | { readonly kind: "missing" }
  | { readonly kind: "dead"; readonly pid: number; readonly url: string }
  | { readonly kind: "no-token" };

export function localHostProblemOf(
  found: Extract<LocalHostLookup, { readonly ok: false }>,
): LocalHostProblem {
  switch (found.problem) {
    case "unreadable":
      return { kind: "unreadable", why: describe(found.cause) };
    case "missing":
      return { kind: "missing" };
    case "dead":
      return { kind: "dead", pid: found.info.pid, url: found.info.url };
    case "no-token":
      return { kind: "no-token" };
  }
}
