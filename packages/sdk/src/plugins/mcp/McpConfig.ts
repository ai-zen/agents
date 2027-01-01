import type { App } from "../../app/App.js";
import { writeFileAtomic } from "../../app/atomic.js";
import { asRecord, describe } from "../../app/document.js";
import {
  mcpEntries,
  mcpFilePath,
  mcpFiles,
  mcp_servers,
  readMcpDocument,
  scanMcpFiles,
} from "./discover.js";
import {
  MCP_WRITABLE_LAYERS,
  type McpConnectable,
  type McpEntry,
  type McpLayer,
  type McpRejectReason,
  type McpServer,
  type McpWriteResult,
} from "./records.js";

export type McpConfigDeps = Pick<App, "paths" | "log" | "translator">;

export interface McpSaveOutcome {
  readonly result: McpWriteResult;
  readonly server?: McpServer;
}

export class McpConfig {
  constructor(private readonly app: McpConfigDeps) {}

  async reload(cwd?: string): Promise<void> {
    await scanMcpFiles(mcpFiles(cwd, this.app.paths), this.app.log, this.app.translator.t);
  }

  async servers(cwd?: string): Promise<readonly McpConnectable[]> {
    return mcp_servers(await this.scan(cwd));
  }

  async entries(cwd?: string): Promise<readonly McpEntry[]> {
    return mcpEntries(await this.scan(cwd));
  }

  async save(cwd: string, layer: McpLayer, server: McpServer): Promise<McpWriteResult> {
    return (await saveMcpServer(this.app, cwd, layer, server)).result;
  }

  async remove(cwd: string, layer: McpLayer, name: string): Promise<McpWriteResult> {
    const opened = await openForWrite(this.app, cwd, layer);
    if (!opened.ok) return opened;

    if (opened.servers[name] === undefined) {
      return {
        ok: false,
        reason: "not-found",
        path: opened.path,
        message: this.app.translator.t('MCP configuration "{path}" has no server named "{name}"', {
          path: opened.path,
          name,
        }),
      };
    }

    delete opened.servers[name];
    await writeMcpConfig(opened.path, opened.file);
    return { ok: true, path: opened.path };
  }

  private async scan(cwd?: string) {
    return scanMcpFiles(mcpFiles(cwd, this.app.paths), this.app.log, this.app.translator.t);
  }
}

export async function saveMcpServer(
  app: McpConfigDeps,
  cwd: string,
  layer: McpLayer,
  server: McpServer,
): Promise<McpSaveOutcome> {
  const opened = await openForWrite(app, cwd, layer);
  if (!opened.ok) return { result: opened };

  const existing = asRecord(opened.servers[server.id]);
  const merged: Record<string, unknown> = { ...existing, ...entryOf(server) };

  if (server.disabled !== true) delete merged.disabled;

  opened.servers[server.id] = merged;
  await writeMcpConfig(opened.path, opened.file);
  const saved = mcpEntries([{ layer, path: opened.path, servers: { [server.id]: merged } }]).find(
    (entry) => entry.server.id === server.id,
  );
  return {
    result: { ok: true, path: opened.path },
    ...(saved === undefined ? {} : { server: saved.server }),
  };
}

async function openForWrite(
  app: McpConfigDeps,
  cwd: string,
  layer: McpLayer,
): Promise<
  | {
      readonly ok: true;
      readonly path: string;
      readonly file: Record<string, unknown>;
      readonly servers: Record<string, unknown>;
    }
  | {
      readonly ok: false;
      readonly reason: McpRejectReason;
      readonly path: string;
      readonly message: string;
    }
> {
  const t = app.translator.t;
  const path = mcpFilePath(layer, cwd, app.paths);

  if (!MCP_WRITABLE_LAYERS.includes(layer)) {
    return {
      ok: false,
      reason: "not-writable",
      path,
      message: t(
        'MCP configuration "{path}" is not written by the host, so it cannot be modified',
        { path },
      ),
    };
  }

  const read = await readMcpDocument(path);
  if (read.kind === "missing") {
    const file: Record<string, unknown> = {};
    const servers: Record<string, unknown> = {};
    file.mcp_servers = servers;
    return { ok: true, path, file, servers };
  }
  if (read.kind === "read-error") {
    return {
      ok: false,
      reason: "unreadable",
      path,
      message: t('Could not read MCP configuration "{path}": {why}', {
        path,
        why: describe(read.cause),
      }),
    };
  }
  if (read.kind === "parse-error") {
    return {
      ok: false,
      reason: "unreadable",
      path,
      message: t('Could not parse MCP configuration "{path}": {why}', {
        path,
        why: describe(read.cause),
      }),
    };
  }
  if (read.kind === "not-object") {
    return {
      ok: false,
      reason: "unreadable",
      path,
      message: t('Could not read MCP configuration "{path}": the content is not a JSON object', {
        path,
      }),
    };
  }

  const file = read.document;
  const declared = file.mcp_servers;

  if (
    declared !== undefined &&
    (typeof declared !== "object" || declared === null || Array.isArray(declared))
  ) {
    return {
      ok: false,
      reason: "unreadable",
      path,
      message: t(
        'Could not read MCP configuration "{path}": the mcp_servers field is not an object',
        { path },
      ),
    };
  }
  const servers = asRecord(declared);
  file.mcp_servers = servers;
  return { ok: true, path, file, servers };
}

async function writeMcpConfig(path: string, document: Record<string, unknown>): Promise<void> {
  await writeFileAtomic(path, `${JSON.stringify(document, null, 2)}\n`);
}

function entryOf(server: McpServer): Record<string, unknown> {
  const { id: _id, transport, ...rest } = server;
  return { ...rest, ...(transport === undefined ? {} : { type: transport }) };
}
