import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import type { App } from "../../app/App.js";
import { asRecord, describe } from "../../app/document.js";
import type { Translator } from "../../app/translator/index.js";
import { mcpEntries, mcpFilePath, mcpFiles, mcp_servers, scanMcpFiles } from "./discover.js";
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

export class McpConfig {
  constructor(private readonly app: McpConfigDeps) {}

  private get t(): Translator {
    return this.app.translator.t;
  }

  async reload(cwd?: string): Promise<void> {
    await scanMcpFiles(mcpFiles(cwd, this.app.paths), this.app.log, this.app.translator.t);
  }

  async servers(cwd?: string): Promise<readonly McpConnectable[]> {
    return mcp_servers(await this.scan(cwd));
  }

  async entries(cwd?: string): Promise<readonly McpEntry[]> {
    return mcpEntries(await this.scan(cwd));
  }

  async layerEntries(cwd: string, layer: McpLayer): Promise<readonly McpEntry[]> {
    const scanned = await scanMcpFiles(
      [{ layer, path: mcpFilePath(layer, cwd, this.app.paths) }],
      this.app.log,
      this.t,
    );
    return mcpEntries(scanned);
  }

  async save(cwd: string, layer: McpLayer, server: McpServer): Promise<McpWriteResult> {
    const opened = await this.openForWrite(cwd, layer);
    if (!opened.ok) return opened;

    const existing = asRecord(opened.servers[server.id]);
    const merged: Record<string, unknown> = { ...existing, ...entryOf(server) };

    if (server.disabled !== true) delete merged.disabled;

    opened.servers[server.id] = merged;
    await this.write(opened.path, opened.file);
    return { ok: true, path: opened.path };
  }

  async remove(cwd: string, layer: McpLayer, name: string): Promise<McpWriteResult> {
    const opened = await this.openForWrite(cwd, layer);
    if (!opened.ok) return opened;

    if (opened.servers[name] === undefined) {
      return {
        ok: false,
        reason: "not-found",
        path: opened.path,
        message: this.t("MCP 配置「{path}」中没有名为「{name}」的服务器", {
          path: opened.path,
          name,
        }),
      };
    }

    delete opened.servers[name];
    await this.write(opened.path, opened.file);
    return { ok: true, path: opened.path };
  }

  private async scan(cwd?: string) {
    return scanMcpFiles(mcpFiles(cwd, this.app.paths), this.app.log, this.app.translator.t);
  }

  private async openForWrite(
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
    const path = mcpFilePath(layer, cwd, this.app.paths);

    if (!MCP_WRITABLE_LAYERS.includes(layer)) {
      return {
        ok: false,
        reason: "not-writable",
        path,
        message: this.t("MCP 配置「{path}」不是由宿主写入的，无法修改", { path }),
      };
    }

    let text: string;
    try {
      text = await readFile(path, "utf-8");
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException | undefined)?.code === "ENOENT") {
        const file: Record<string, unknown> = {};
        const servers: Record<string, unknown> = {};
        file.mcp_servers = servers;
        return { ok: true, path, file, servers };
      }
      return {
        ok: false,
        reason: "unreadable",
        path,
        message: this.t("无法读取 MCP 配置「{path}」：{why}", { path, why: describe(cause) }),
      };
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (cause) {
      return {
        ok: false,
        reason: "unreadable",
        path,
        message: this.t("无法解析 MCP 配置「{path}」：{why}", { path, why: describe(cause) }),
      };
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return {
        ok: false,
        reason: "unreadable",
        path,
        message: this.t("无法读取 MCP 配置「{path}」：内容不是 JSON 对象", { path }),
      };
    }

    const file = parsed as Record<string, unknown>;
    const declared = file.mcp_servers;

    if (
      declared !== undefined &&
      (typeof declared !== "object" || declared === null || Array.isArray(declared))
    ) {
      return {
        ok: false,
        reason: "unreadable",
        path,
        message: this.t("无法读取 MCP 配置「{path}」：mcp_servers 字段不是对象", { path }),
      };
    }
    const servers = asRecord(declared);
    file.mcp_servers = servers;
    return { ok: true, path, file, servers };
  }

  private async write(path: string, document: Record<string, unknown>): Promise<void> {
    await mkdir(dirname(path), { recursive: true });
    const temporary = `${path}.${process.pid}.tmp`;
    await writeFile(temporary, `${JSON.stringify(document, null, 2)}\n`, "utf-8");
    await rename(temporary, path);
  }
}

function entryOf(server: McpServer): Record<string, unknown> {
  const { id: _id, transport, ...rest } = server;
  return { ...rest, ...(transport === undefined ? {} : { type: transport }) };
}
