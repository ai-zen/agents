import { access, mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import type { Paths } from "../../app/App.js";
import type { Clock, Log } from "../../app/ports.js";
import type { Translator } from "../../app/translator/index.js";
import { describe } from "../../app/document.js";
import { ownGenerationProblem, stamped } from "../../app/generation.js";
import type { FactoryAgentDefinitionDocument, FactoryDocuments } from "../../app/seed.js";
import { mcpFilePath } from "../mcp/discover.js";
import type { NewNotice } from "../notice/Notices.js";

export type BootstrapOutcome = "seeded" | "recovered" | "synced" | "kept" | "skipped";

export interface BootstrapReport {
  readonly agent: BootstrapOutcome;
  readonly mcp: BootstrapOutcome;

  readonly archived: readonly { readonly path: string; readonly archived: string }[];
}

export const CONFIG_RECOVERED_NOTICE_CODE = "config-recovered";

export function configRecoveredNotice(
  archived: readonly { readonly path: string; readonly archived: string }[],
  t: Translator,
): NewNotice {
  const sentences = archived.map(({ path, archived: remains }) =>
    t("无法读取「{path}」，已将其改名归档为「{archived}」，并写回出厂默认值", {
      path,
      archived: remains,
    }),
  );
  return {
    level: "warning",
    code: CONFIG_RECOVERED_NOTICE_CODE,
    durationMs: null,

    message: `${sentences.join(t("；"))}${t("。")}`,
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

  const [agentStep, mcpStep] = await Promise.all([
    ensureDefaultAgent(paths.agentsDir, seed, deps),
    ensureDefaultMcpConfig(mcpFilePath("user", paths.dataRoot, paths), seed, deps),
  ]);

  for (const step of [agentStep, mcpStep]) {
    if (step.archived !== undefined) archived.push({ ...step.archived });
    if (step.warning !== undefined) deps.log.warn(step.warning);
  }

  return { agent: agentStep.outcome, mcp: mcpStep.outcome, archived };
}

async function ensureDirs(paths: Paths): Promise<void> {
  await Promise.all([
    mkdir(paths.generationDir, { recursive: true }),
    mkdir(paths.agentsDir, { recursive: true }),
  ]);
}

async function ensureDefaultAgent(
  agentsDir: string,
  seed: FactoryDocuments,
  deps: BootstrapDeps,
): Promise<BootstrapStep> {
  const path = join(agentsDir, `${seed.agent.id}.json`);
  const read = await readJsonFile(path, deps.t);

  if (read.kind === "missing")
    return { outcome: await seedDefinition(agentsDir, path, seed.agent) };
  if (read.kind === "broken") {
    const kept = await archiveBroken(path, deps.clock);
    const warning = deps.t(
      "无法读取「{path}」：{why}；已将其改名归档为「{archived}」，并写回出厂默认的助手定义",
      {
        path,
        why: read.why,
        archived: kept,
      },
    );
    await writeDefinition(path, seed.agent);
    return { outcome: "recovered", archived: { path, archived: kept }, warning };
  }

  refuseForeign(path, read.document, deps.t);

  if (read.document.custom === true) return { outcome: "kept" };

  const messages = seed.agent.messages;
  if (sameMessages(read.document.messages, messages)) return { outcome: "kept" };
  await writeJsonFile(
    path,
    stamped({
      ...read.document,
      messages,
      updatedAt: new Date().toISOString(),
    }),
  );
  return { outcome: "synced" };
}

async function ensureDefaultMcpConfig(
  path: string,
  seed: FactoryDocuments,
  deps: BootstrapDeps,
): Promise<BootstrapStep> {
  const read = await readJsonFile(path, deps.t);

  if (read.kind === "missing") {
    await writeJsonFile(path, seed.mcp);
    return { outcome: "seeded" };
  }
  if (read.kind === "broken") {
    const kept = await archiveBroken(path, deps.clock);
    const warning = deps.t(
      "无法读取「{path}」：{why}；已将其改名归档为「{archived}」，并写回出厂默认的 MCP 配置",
      {
        path,
        why: read.why,
        archived: kept,
      },
    );
    await writeJsonFile(path, seed.mcp);
    return { outcome: "recovered", archived: { path, archived: kept }, warning };
  }
  return { outcome: "kept" };
}

async function seedDefinition(
  dir: string,
  path: string,
  template: FactoryAgentDefinitionDocument | Record<string, unknown>,
): Promise<BootstrapOutcome> {
  await mkdir(dir, { recursive: true });
  const existing = await readdir(dir).catch(() => [] as string[]);
  if (existing.some((file) => file.endsWith(".json"))) return "skipped";
  await writeDefinition(path, template);
  return "seeded";
}

async function writeDefinition(
  path: string,
  template: FactoryAgentDefinitionDocument | Record<string, unknown>,
): Promise<void> {
  const now = new Date().toISOString();
  await writeJsonFile(path, stamped({ ...template, createdAt: now, updatedAt: now }));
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
    return { kind: "broken", why: t("不是有效的 JSON：{why}", { why: describe(cause) }) };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { kind: "broken", why: t("不是 JSON 对象") };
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
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(document, null, 2)}\n`, "utf-8");
  await rename(temporary, path);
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
