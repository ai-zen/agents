import { access, mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import type { Paths } from "./App.js";
import type { Clock, Log } from "./ports.js";
import { writeFileAtomic } from "./atomic.js";
import type { Translator } from "./translator/index.js";
import { describe } from "./document.js";
import { ownGenerationProblem, stamped } from "./generation.js";
import type {
  FactoryAgentDefinitionDocument,
  FactoryDocuments,
  FactorySkillDocument,
} from "./seed.js";
import { mcpFilePath } from "../plugins/mcp/discover.js";
import type { NewNotice } from "../plugins/notice/Notices.js";

export type BootstrapOutcome = "seeded" | "recovered" | "synced" | "kept";

export interface BootstrapReport {
  readonly agent: BootstrapOutcome;
  readonly mcp: BootstrapOutcome;
  readonly skills: BootstrapOutcome;

  readonly archived: readonly { readonly path: string; readonly archived: string }[];
}

const CONFIG_RECOVERED_NOTICE_CODE = "config-recovered";

export function configRecoveredNotice(
  archived: readonly { readonly path: string; readonly archived: string }[],
  t: Translator,
): NewNotice {
  const sentences = archived.map(({ path, archived: remains }) =>
    t(
      'Could not read "{path}"; it was renamed to "{archived}" for archival, and the factory default was written back',
      {
        path,
        archived: remains,
      },
    ),
  );
  return {
    level: "warning",
    code: CONFIG_RECOVERED_NOTICE_CODE,
    duration_ms: null,

    message: `${sentences.join(t("; "))}${t(".")}`,
  };
}

type ReadOutcome =
  | { readonly kind: "missing" }
  | { readonly kind: "broken"; readonly why: string }
  | { readonly kind: "document"; readonly document: Record<string, unknown> };

export interface BootstrapDeps {
  readonly clock: Clock;

  readonly log: Log;

  readonly t: Translator;
}

interface BootstrapStep {
  readonly outcome: BootstrapOutcome;
  readonly archived?: { readonly path: string; readonly archived: string };
  readonly warning?: string;
}

export async function bootstrapDataRoot(
  paths: Paths,
  seed: FactoryDocuments,
  deps: BootstrapDeps,
): Promise<BootstrapReport> {
  const archived: { path: string; archived: string }[] = [];

  await ensureDirs(paths);

  const agentSteps = await Promise.all(
    seed.agents.map((template) => ensureSeedAgent(paths.agentsDir, template, deps)),
  );
  for (const step of agentSteps) {
    if (step.archived !== undefined) archived.push({ ...step.archived });
    if (step.warning !== undefined) deps.log.warn(step.warning);
  }

  const mcpStep = await ensureDefaultMcpConfig(
    mcpFilePath("user", paths.dataRoot, paths),
    seed,
    deps,
  );
  if (mcpStep.archived !== undefined) archived.push({ ...mcpStep.archived });
  if (mcpStep.warning !== undefined) deps.log.warn(mcpStep.warning);

  const skillSteps = await Promise.all(
    seed.skills.map((skill) => ensureSeedSkill(paths.generationDir, skill)),
  );

  return {
    agent: combinedOutcome(agentSteps.map((step) => step.outcome)),
    mcp: mcpStep.outcome,
    skills: combinedOutcome(skillSteps.map((step) => step.outcome)),
    archived,
  };
}

function combinedOutcome(outcomes: readonly BootstrapOutcome[]): BootstrapOutcome {
  if (outcomes.includes("recovered")) return "recovered";
  if (outcomes.includes("seeded")) return "seeded";
  if (outcomes.includes("synced")) return "synced";
  return "kept";
}

async function ensureDirs(paths: Paths): Promise<void> {
  await Promise.all([
    mkdir(paths.generationDir, { recursive: true }),
    mkdir(paths.agentsDir, { recursive: true }),
  ]);
}

async function ensureSeedSkill(
  generationDir: string,
  skill: FactorySkillDocument,
): Promise<BootstrapStep> {
  const dir = join(generationDir, "skills", skill.id);
  if (await exists(dir)) return { outcome: "kept" };

  for (const file of skill.files) {
    const path = join(dir, file.path);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, file.content, "utf-8");
  }
  return { outcome: "seeded" };
}

async function ensureSeedAgent(
  agentsDir: string,
  template: FactoryAgentDefinitionDocument,
  deps: BootstrapDeps,
): Promise<BootstrapStep> {
  const path = join(agentsDir, `${template.id}.json`);
  const read = await readOrRecoverJson(
    path,
    deps,
    () => writeDefinition(path, template),
    (why, kept) =>
      deps.t(
        'Could not read "{path}": {why}; it was renamed to "{archived}" for archival, and the factory default agent definition was written back',
        { path, why, archived: kept },
      ),
  );
  if (read.kind === "done") return read.step;
  const { document } = read;

  refuseForeign(path, document, deps.t);

  if (document.custom === true) return { outcome: "kept" };

  const messages = template.messages;
  if (sameMessages(document.messages, messages)) return { outcome: "kept" };
  await writeJsonFile(
    path,
    stamped({
      ...document,
      messages,
      updated_at: new Date().toISOString(),
    }),
  );
  return { outcome: "synced" };
}

async function ensureDefaultMcpConfig(
  path: string,
  seed: FactoryDocuments,
  deps: BootstrapDeps,
): Promise<BootstrapStep> {
  const read = await readOrRecoverJson(
    path,
    deps,
    () => writeJsonFile(path, seed.mcp),
    (why, kept) =>
      deps.t(
        'Could not read "{path}": {why}; it was renamed to "{archived}" for archival, and the factory default MCP configuration was written back',
        { path, why, archived: kept },
      ),
  );
  return read.kind === "done" ? read.step : { outcome: "kept" };
}

type Recovered =
  | { readonly kind: "document"; readonly document: Record<string, unknown> }
  | { readonly kind: "done"; readonly step: BootstrapStep };

async function readOrRecoverJson(
  path: string,
  deps: BootstrapDeps,
  writeDefault: () => Promise<void>,
  warning: (why: string, kept: string) => string,
): Promise<Recovered> {
  const read = await readJsonFile(path, deps.t);
  if (read.kind === "document") return { kind: "document", document: read.document };
  if (read.kind === "missing") {
    await writeDefault();
    return { kind: "done", step: { outcome: "seeded" } };
  }
  const kept = await archiveBroken(path, deps.clock);
  const warn = warning(read.why, kept);
  await writeDefault();
  return {
    kind: "done",
    step: { outcome: "recovered", archived: { path, archived: kept }, warning: warn },
  };
}

async function writeDefinition(
  path: string,
  template: FactoryAgentDefinitionDocument | Record<string, unknown>,
): Promise<void> {
  const now = new Date().toISOString();
  await writeJsonFile(path, stamped({ ...template, created_at: now, updated_at: now }));
}

function refuseForeign(path: string, document: Record<string, unknown>, t: Translator): void {
  const problem = ownGenerationProblem(document, path, t);
  if (problem !== null) throw new Error(problem);
}

async function readJsonFile(path: string, t: Translator): Promise<ReadOutcome> {
  let text: string;
  try {
    text = await readFile(path, "utf-8");
  } catch (cause) {
    if (isMissing(cause)) return { kind: "missing" };
    return { kind: "broken", why: describe(cause) };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (cause) {
    return { kind: "broken", why: t("it is not valid JSON: {why}", { why: describe(cause) }) };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { kind: "broken", why: t("it is not a JSON object") };
  }
  return { kind: "document", document: parsed as Record<string, unknown> };
}

async function archiveBroken(path: string, clock: Clock): Promise<string> {
  const base = `${path}.broken`;
  let target = base;
  for (let index = 0; await exists(target); index += 1) {
    target = index === 0 ? `${base}.${clock.now()}` : `${base}.${clock.now()}-${index}`;
  }
  await rename(path, target);
  return target;
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

export async function writeJsonFile(path: string, document: unknown): Promise<void> {
  await writeFileAtomic(path, `${JSON.stringify(document, null, 2)}\n`);
}

function sameMessages(existing: unknown, factory: readonly { role: string; content: string }[]) {
  if (!Array.isArray(existing) || existing.length !== factory.length) return false;
  return factory.every((message, index) => {
    const row = existing[index];
    if (typeof row !== "object" || row === null) return false;
    const current = row as Record<string, unknown>;
    return (
      current.role === message.role &&
      JSON.stringify(current.content) === JSON.stringify(message.content)
    );
  });
}

function isMissing(cause: unknown): boolean {
  return (cause as NodeJS.ErrnoException | undefined)?.code === "ENOENT";
}
