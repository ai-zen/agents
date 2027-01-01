import { readFile } from "node:fs/promises";
import { passThrough, type Translator } from "../../app/translator/index.js";
import { join } from "node:path";

import type { Paths } from "../../app/App.js";
import type { Log } from "../../app/ports.js";
import { asArray, asRecord, describe, textOf } from "../../app/document.js";
import { migrateMcpDocument } from "../../app/legacy.js";
import { writeFileAtomic } from "../../app/atomic.js";
import {
  MCP_LAYERS,
  type McpConnectable,
  type McpEntry,
  type McpLayer,
  type McpServer,
  type McpTransport,
} from "./records.js";

export interface McpFile {
  readonly layer: McpLayer;
  readonly path: string;
}

export interface ScannedLayer extends McpFile {
  readonly servers: Readonly<Record<string, unknown>>;
}

const PROJECT_LAYERS: readonly McpLayer[] = ["workspace", "workspaceAiZen", "workspaceAgents"];

export function mcpFiles(cwd: string | undefined, paths: Paths): readonly McpFile[] {
  const home: string | undefined = paths.homeDir;
  const files: McpFile[] = [];
  for (const layer of MCP_LAYERS) {
    if (cwd === undefined && PROJECT_LAYERS.includes(layer)) continue;
    if (layer === "userAgents" && (home === undefined || home === "")) continue;
    files.push({ layer, path: mcpFilePath(layer, cwd ?? "", paths) });
  }
  return files;
}

export function mcpFilePath(layer: McpLayer, cwd: string, paths: Paths): string {
  switch (layer) {
    case "workspace":
      return join(cwd, ".mcp.json");
    case "workspaceAiZen":
      return join(cwd, ".ai-zen", "mcp.json");
    case "workspaceAgents":
      return join(cwd, ".agents", "mcp.json");
    case "user":
      return join(paths.generationDir, "mcp.json");
    case "userAgents":
      return join(paths.homeDir, ".agents", "mcp.json");
  }
}

export async function scanMcpFiles(
  files: readonly McpFile[],
  log: Log,
  t: Translator = passThrough,
): Promise<readonly ScannedLayer[]> {
  const scanned: ScannedLayer[] = [];
  for (const file of files) scanned.push(await readLayer(file, log, t));
  return scanned;
}

type McpDocumentRead =
  | { readonly kind: "ok"; readonly document: Record<string, unknown> }
  | { readonly kind: "missing" }
  | { readonly kind: "read-error"; readonly cause: unknown }
  | { readonly kind: "parse-error"; readonly cause: unknown }
  | { readonly kind: "not-object" };

export async function readMcpDocument(path: string): Promise<McpDocumentRead> {
  let text: string;
  try {
    text = await readFile(path, "utf-8");
  } catch (cause) {
    if (isMissing(cause)) return { kind: "missing" };
    return { kind: "read-error", cause };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (cause) {
    return { kind: "parse-error", cause };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { kind: "not-object" };
  }
  return { kind: "ok", document: asRecord(parsed) };
}

async function readLayer(file: McpFile, log: Log, t: Translator): Promise<ScannedLayer> {
  const empty: ScannedLayer = { ...file, servers: {} };
  const read = await readMcpDocument(file.path);
  if (read.kind === "missing") return empty;
  if (read.kind === "read-error") {
    log.warn(
      t('[mcp] Cannot read "{file}": {why}; this layer contributes nothing', {
        file: file.path,
        why: describe(read.cause),
      }),
    );
    return empty;
  }
  if (read.kind === "parse-error") {
    log.warn(
      t('[mcp] Cannot parse "{file}": {why}; this layer contributes nothing', {
        file: file.path,
        why: describe(read.cause),
      }),
    );
    return empty;
  }
  if (read.kind === "not-object") {
    log.warn(
      t('[mcp] Cannot read "{file}": it is not a JSON object; this layer contributes nothing', {
        file: file.path,
      }),
    );
    return empty;
  }

  const raw = read.document;
  const migrated = migrateMcpDocument(raw);
  const document = migrated.value;
  const declared = document.mcp_servers;

  if (
    migrated.changed &&
    typeof declared === "object" &&
    declared !== null &&
    !Array.isArray(declared)
  ) {
    try {
      await writeMcpDocument(file.path, document);
    } catch (cause) {
      log.warn(
        t('Could not write back the migrated MCP configuration "{file}": {why}', {
          file: file.path,
          why: describe(cause),
        }),
      );
    }
  }

  if (declared === undefined) return empty;
  if (typeof declared !== "object" || declared === null || Array.isArray(declared)) {
    log.warn(
      t(
        '[mcp] Cannot read "{file}": its "mcp_servers" is not an object; this layer contributes nothing',
        {
          file: file.path,
        },
      ),
    );
    return empty;
  }
  return { ...file, servers: declared as Record<string, unknown> };
}

async function writeMcpDocument(path: string, document: Record<string, unknown>): Promise<void> {
  await writeFileAtomic(path, `${JSON.stringify(document, null, 2)}\n`);
}

export function mcp_servers(scanned: readonly ScannedLayer[]): readonly McpConnectable[] {
  const servers: McpConnectable[] = [];
  eachClaimed(scanned, (name, raw) => {
    const server = serverOf(name, raw);
    if (server.disabled === true || server.transport === undefined) return;
    servers.push({ ...server, transport: server.transport });
  });
  return servers;
}

export function mcpEntries(scanned: readonly ScannedLayer[]): readonly McpEntry[] {
  const entries: McpEntry[] = [];
  eachClaimed(scanned, (name, raw, file) => {
    entries.push({ server: serverOf(name, raw), layer: file.layer, path: file.path });
  });
  return entries;
}

function eachClaimed(
  scanned: readonly ScannedLayer[],
  visit: (name: string, raw: Record<string, unknown>, file: McpFile) => void,
): void {
  const seen = new Set<string>();
  for (const file of scanned) {
    for (const name of Object.keys(file.servers)) {
      if (seen.has(name)) continue;
      const entry = file.servers[name];
      if (typeof entry !== "object" || entry === null) continue;
      seen.add(name);
      visit(name, entry as Record<string, unknown>, file);
    }
  }
}

function transportOf(raw: Record<string, unknown>): McpTransport | undefined {
  const declared = raw.type ?? raw.transport ?? raw.transportType;
  if (declared === "stdio" || declared === "http" || declared === "sse") return declared;

  if (textOf(raw.command) !== undefined) return "stdio";
  if (textOf(raw.url) !== undefined) return "http";
  return undefined;
}

function serverOf(name: string, raw: Record<string, unknown>): McpServer {
  const transport = transportOf(raw);
  const description = textOf(raw.description);
  const command = textOf(raw.command);
  const url = textOf(raw.url);
  const args = asArray(raw.args).filter((item): item is string => typeof item === "string");
  const env = stringMapOf(raw.env);
  const headers = stringMapOf(raw.headers);
  const oauth = objectOf(raw.oauth);
  return {
    id: name,
    ...(transport === undefined ? {} : { transport }),
    ...(raw.disabled === true ? { disabled: true } : {}),
    ...(description === undefined ? {} : { description }),
    ...(command === undefined ? {} : { command }),
    ...(args.length === 0 ? {} : { args }),
    ...(env === undefined ? {} : { env }),
    ...(url === undefined ? {} : { url }),
    ...(headers === undefined ? {} : { headers }),
    ...(oauth === undefined ? {} : { oauth }),
  };
}

function stringMapOf(value: unknown): Readonly<Record<string, string>> | undefined {
  const raw = asRecord(value);
  const found: Record<string, string> = {};
  for (const [key, item] of Object.entries(raw)) {
    if (typeof item === "string") found[key] = item;
  }
  return Object.keys(found).length === 0 ? undefined : found;
}

function objectOf(value: unknown): Readonly<Record<string, unknown>> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  return value as Readonly<Record<string, unknown>>;
}

function isMissing(cause: unknown): boolean {
  return (cause as NodeJS.ErrnoException | undefined)?.code === "ENOENT";
}
