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
import type { Candidate, DomainName, Source } from "./Sources.js";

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

const EXCLUDED: Readonly<Record<AssemblyShape, readonly string[]>> = {
  human: [],

  child: [],
  "one-shot": ONE_SHOT_EXCLUDED,
};

export function assemble(app: AssemblyDeps, request: AssemblyRequest & { cwd: string }): Assembly {
  const t = app.translator.t;
  const permissions = permissionsIn(
    request.permissions,
    t("「{cwd}」的组装请求", { cwd: request.cwd }),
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
        t("来源「{source}」未能报出「{cwd}」的候选：{why}；已跳过", {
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
          t("来源「{source}」：「{name}」已被来源「{winner}」占用（后登记的生效）；已丢弃", {
            source: source.id,
            name: candidate.name,
            winner: winner?.id ?? t("未知"),
          }),
        );
        continue;
      }

      const available = availabilityOf(candidate);
      if (available.requires !== undefined && !app.has(available.requires)) {
        report.push({ name: candidate.name, why: "missing-domain", domain: available.requires });
        continue;
      }
      if (available.requiresImageModels === true && !hasImageModels) {
        report.push({ name: candidate.name, why: "image-models-missing" });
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
    app.log.warn(
      t("组装时剔除了「{name}」：{why}", { name: rejection.name, why: reasonOf(rejection, t) }),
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

  return { tools, allowed: { allow: allowed }, report };
}

function reasonOf(rejection: Rejection, t: Translator): string {
  switch (rejection.why) {
    case "missing-domain":
      return t("未安装「{domain}」域", { domain: rejection.domain });
    case "image-models-missing":
      return t("模型目录中没有图片模型");
    case "model-input":
      return t("该模型不收「{needs}」输入", { needs: rejection.needs });
    case "not-allowed":
      return t("不在「{dimension}」权限的允许清单中", { dimension: rejection.dimension });
    case "denied":
      return t("在「{dimension}」权限的禁止清单中", { dimension: rejection.dimension });
    case "excluded":
      return t("不提供给「{by}」那种组装", { by: rejection.by });
  }
}

function availabilityOf(candidate: Candidate): {
  requires?: DomainName;
  requiresModelInput?: "image" | "file";
  requiresImageModels?: boolean;
} {
  if (typeof candidate.tool === "function") {
    return {
      ...(candidate.requires === undefined ? {} : { requires: candidate.requires }),
      ...(candidate.requiresModelInput === undefined
        ? {}
        : { requiresModelInput: candidate.requiresModelInput }),
      ...(candidate.requiresImageModels === undefined
        ? {}
        : { requiresImageModels: candidate.requiresImageModels }),
    };
  }
  const tool = candidate.tool as Tool & { readonly requiresImageModels?: boolean };
  return {
    requires: (candidate.requires ?? candidate.tool.requires) as DomainName | undefined,
    requiresModelInput: candidate.requiresModelInput ?? candidate.tool.requiresModelInput,
    ...((candidate.requiresImageModels ?? tool.requiresImageModels)
      ? { requiresImageModels: true }
      : {}),
  };
}
