import type { ModelDeclaration, Tool } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import {
  type Dimension,
  type PermissionNames,
  type Permissions,
  permissionsIn,
  verdictOf,
} from "../agents/Permissions.js";
import { ASYNC_CANCEL_TOOL, ASYNC_EXEC_TOOL } from "../async-tasks/names.js";
import { FIND_SESSION_CONTENT_TOOL, READ_SESSION_CONTENT_TOOL } from "../search/names.js";
import {
  SCHEDULE_CREATE_TOOL,
  SCHEDULE_DELETE_TOOL,
  SCHEDULE_LIST_TOOL,
  SCHEDULE_UPDATE_TOOL,
} from "../schedules/names.js";
import {
  CREATE_SESSION_TOOL,
  POST_MESSAGE_TOOL,
  READ_SESSION_STATUS_TOOL,
  WAKE_SESSION_TOOL,
} from "../session/peers/names.js";
import { describe } from "../../app/document.js";
import type { Translator } from "../../app/translator/index.js";
import type { Candidate, Source } from "./Sources.js";

export type AssemblyShape = "human" | "child" | "one-shot";

export type Rejection =
  | { readonly name: string; readonly why: "missing-domain"; readonly domain: string }
  | { readonly name: string; readonly why: "image-models-missing" }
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

export interface Assembly {
  readonly tools: readonly Tool[];
  readonly allowed: PermissionNames;
  readonly report: readonly Rejection[];
}

export interface AssemblyRequest {
  readonly model: ModelDeclaration;
  readonly permissions: Permissions;
  readonly shape: AssemblyShape;
}

export type AssemblyDeps = Pick<App, "sources" | "has" | "log" | "translator" | "models">;

const ONE_SHOT_EXCLUDED = [
  CREATE_SESSION_TOOL,
  READ_SESSION_STATUS_TOOL,
  WAKE_SESSION_TOOL,
  POST_MESSAGE_TOOL,

  ASYNC_EXEC_TOOL,
  ASYNC_CANCEL_TOOL,

  FIND_SESSION_CONTENT_TOOL,
  READ_SESSION_CONTENT_TOOL,

  SCHEDULE_CREATE_TOOL,
  SCHEDULE_LIST_TOOL,
  SCHEDULE_UPDATE_TOOL,
  SCHEDULE_DELETE_TOOL,
] as const;

export function assemble(app: AssemblyDeps, request: AssemblyRequest & { cwd: string }): Assembly {
  const t = app.translator.t;
  const permissions = permissionsIn(
    request.permissions,
    t('the assembly request of "{cwd}"', { cwd: request.cwd }),
    app.log,
    t,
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
        t('Source "{source}" failed to report its candidates for "{cwd}": {why}; skipped', {
          source: source.id,
          cwd: request.cwd,
          why: describe(cause),
        }),
      );
    }
  }

  const owner = new Map<string, Source>();
  for (const { source, candidates } of listed) {
    for (const candidate of candidates) owner.set(candidate.name, source);
  }

  const report: Rejection[] = [];
  const allowed: Record<Dimension, string[]> = { tools: [], skills: [], mcps: [] };
  const hasImageModels = (app.models?.image_models().length ?? 0) > 0;
  const kept: { source: Source; names: string[] }[] = [];

  for (const { source, candidates } of listed) {
    const names: string[] = [];
    for (const candidate of candidates) {
      const winner = owner.get(candidate.name);
      if (winner !== source) {
        app.log.warn(
          t(
            'Source "{source}": "{name}" is taken by source "{winner}" (later registration wins); dropped',
            {
              source: source.id,
              name: candidate.name,
              winner: winner?.id ?? t("unknown"),
            },
          ),
        );
        continue;
      }

      if (candidate.requires !== undefined && !app.has(candidate.requires)) {
        report.push({ name: candidate.name, why: "missing-domain", domain: candidate.requires });
        continue;
      }
      if (candidate.requiresImageModels === true && !hasImageModels) {
        report.push({ name: candidate.name, why: "image-models-missing" });
        continue;
      }
      if (
        candidate.requiresModelInput !== undefined &&
        !request.model.input.includes(candidate.requiresModelInput)
      ) {
        report.push({
          name: candidate.name,
          why: "model-input",
          needs: candidate.requiresModelInput,
        });
        continue;
      }

      const verdict = verdictOf(permissions, candidate.dimension, candidate.name);
      if (verdict !== undefined) {
        report.push({ name: candidate.name, why: verdict, dimension: candidate.dimension });
        continue;
      }

      if (
        request.shape === "one-shot" &&
        (ONE_SHOT_EXCLUDED as readonly string[]).includes(candidate.name)
      ) {
        report.push({ name: candidate.name, why: "excluded", by: "one-shot" });
        continue;
      }

      names.push(candidate.name);
      allowed[candidate.dimension].push(candidate.name);
    }
    if (names.length > 0) kept.push({ source, names });
  }

  for (const rejection of report) {
    app.log.warn(
      t('Assembly rejected "{name}": {why}', { name: rejection.name, why: reasonOf(rejection, t) }),
    );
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

  return { tools, allowed, report };
}

function reasonOf(rejection: Rejection, t: Translator): string {
  switch (rejection.why) {
    case "missing-domain":
      return t('the "{domain}" domain is not installed', { domain: rejection.domain });
    case "image-models-missing":
      return t("no image model is configured in the model catalog");
    case "model-input":
      return t('the model does not take "{needs}" input', { needs: rejection.needs });
    case "not-allowed":
      return t('not listed in the "{dimension}" permission allow list', {
        dimension: rejection.dimension,
      });
    case "denied":
      return t('listed in the "{dimension}" permission deny list', {
        dimension: rejection.dimension,
      });
    case "excluded":
      return t('never given to a "{by}" assembly', { by: rejection.by });
  }
}
