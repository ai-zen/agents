import type { ModelDeclaration, Tool } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import {
  type Dimension,
  type PermissionNames,
  type Permissions,
  permissionsIn,
  verdictOf,
} from "../definition/Permissions.js";
import { ASYNC_EXEC_TOOL, ASYNC_TIMEOUT_TOOL } from "../../plugins/async-tasks/names.js";
import {
  CREATE_SESSION_TOOL,
  POST_MESSAGE_TOOL,
  READ_SESSION_STATUS_TOOL,
  WAKE_SESSION_TOOL,
} from "../session/peers/names.js";
import { describe } from "../../app/document.js";
import type { Candidate, DomainName, Source } from "./Sources.js";

export type AssemblyShape = "human" | "child" | "one-shot";

export type Rejection =
  | { readonly name: string; readonly why: "missing-domain"; readonly domain: string }
  | { readonly name: string; readonly why: "model-input"; readonly needs: "image" | "file" }
  | {
      readonly name: string;
      readonly why: "not-allowed" | "denied";
      readonly dimension: Dimension;
    }
  | {
      readonly name: string;
      readonly why: "excluded";
      readonly by: "one-shot" | "child-session";
    };

export interface AllowedNames {
  readonly allow: PermissionNames;
}

export interface Assembly {
  readonly tools: readonly Tool[];
  readonly allowed: AllowedNames;
  readonly report: readonly Rejection[];
}

export interface AssemblyRequest {
  readonly model: ModelDeclaration;
  readonly permissions: Permissions;
  readonly shape: AssemblyShape;
}

export type AssemblyDeps = Pick<App, "sources" | "has" | "log">;

const ONE_SHOT_EXCLUDED = [
  CREATE_SESSION_TOOL,
  READ_SESSION_STATUS_TOOL,
  WAKE_SESSION_TOOL,
  POST_MESSAGE_TOOL,

  ASYNC_EXEC_TOOL,
  ASYNC_TIMEOUT_TOOL,
] as const;

const EXCLUDED: Readonly<Record<AssemblyShape, readonly string[]>> = {
  human: [],

  child: [],
  "one-shot": ONE_SHOT_EXCLUDED,
};

export function assemble(app: AssemblyDeps, request: AssemblyRequest & { cwd: string }): Assembly {
  const permissions = permissionsIn(
    request.permissions,
    `the assembly request of "${request.cwd}"`,
    app.log,
  );
  const sources = app.sources.list();

  const listed: { source: Source; candidates: readonly Candidate[] }[] = [];
  for (const source of sources) {
    try {
      listed.push({
        source,
        candidates: source.candidates({ cwd: request.cwd, model: request.model }),
      });
    } catch (cause) {
      app.log.warn(
        `Source "${source.id}" failed to report its candidates for "${request.cwd}": ${describe(cause)}; skipped`,
      );
    }
  }

  const owner = new Map<string, Source>();
  for (const { source, candidates } of listed) {
    for (const candidate of candidates) owner.set(candidate.name, source);
  }

  const report: Rejection[] = [];
  const allowed: Record<Dimension, string[]> = { tools: [], skills: [], mcps: [] };
  const kept: { source: Source; names: string[] }[] = [];

  for (const { source, candidates } of listed) {
    const names: string[] = [];
    for (const candidate of candidates) {
      const winner = owner.get(candidate.name);
      if (winner !== source) {
        app.log.warn(
          `Source "${source.id}": "${candidate.name}" is taken by source "${winner?.id ?? "unknown"}" (later registration wins); dropped`,
        );
        continue;
      }

      const available = availabilityOf(candidate);
      if (available.requires !== undefined && !app.has(available.requires)) {
        report.push({ name: candidate.name, why: "missing-domain", domain: available.requires });
        continue;
      }
      if (
        available.requiresModelInput !== undefined &&
        !request.model.input.includes(available.requiresModelInput)
      ) {
        report.push({
          name: candidate.name,
          why: "model-input",
          needs: available.requiresModelInput,
        });
        continue;
      }

      const verdict = verdictOf(permissions, candidate.dimension, candidate.name);
      if (verdict !== undefined) {
        report.push({ name: candidate.name, why: verdict, dimension: candidate.dimension });
        continue;
      }

      if (request.shape !== "human" && EXCLUDED[request.shape].includes(candidate.name)) {
        report.push({
          name: candidate.name,
          why: "excluded",
          by: request.shape === "child" ? "child-session" : request.shape,
        });
        continue;
      }

      names.push(candidate.name);
      allowed[candidate.dimension].push(candidate.name);
    }
    if (names.length > 0) kept.push({ source, names });
  }

  for (const rejection of report) {
    app.log.warn(`Assembly rejected "${rejection.name}": ${reasonOf(rejection)}`);
  }

  const perDimension: Permissions = {
    tools: { allow: allowed.tools },
    skills: { allow: allowed.skills },
    mcps: { allow: allowed.mcps },
  };
  const tools: Tool[] = [];
  for (const { source, names } of kept) {
    tools.push(
      ...source.instantiate({
        cwd: request.cwd,
        model: request.model,
        allowed: perDimension,
        names,
      }),
    );
  }

  return { tools, allowed: { allow: allowed }, report };
}

function reasonOf(rejection: Rejection): string {
  switch (rejection.why) {
    case "missing-domain":
      return `the "${rejection.domain}" domain is not installed`;
    case "model-input":
      return `the model does not take "${rejection.needs}" input`;
    case "not-allowed":
      return `not listed in the "${rejection.dimension}" permission allow list`;
    case "denied":
      return `listed in the "${rejection.dimension}" permission deny list`;
    case "excluded":
      return `never given to a "${rejection.by}" assembly`;
  }
}

function availabilityOf(candidate: Candidate): {
  requires?: DomainName;
  requiresModelInput?: "image" | "file";
} {
  if (typeof candidate.tool === "function") {
    return {
      ...(candidate.requires === undefined ? {} : { requires: candidate.requires }),
      ...(candidate.requiresModelInput === undefined
        ? {}
        : { requiresModelInput: candidate.requiresModelInput }),
    };
  }
  return {
    requires: (candidate.requires ?? candidate.tool.requires) as DomainName | undefined,
    requiresModelInput: candidate.requiresModelInput ?? candidate.tool.requiresModelInput,
  };
}
