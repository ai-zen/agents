import { resolve } from "node:path";

import {
  Client,
  SSEClientTransport,
  StreamableHTTPClientTransport,
  type Transport,
} from "@modelcontextprotocol/client";
import { SkillsClient } from "@modelcontextprotocol/client/ext/skills";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

import type { App } from "../../app/App.js";
import { describe } from "../../app/document.js";
import type { Translator } from "../../app/translator/index.js";
import { McpElicitation } from "./McpElicitation.js";
import { McpTaskBridge } from "./McpTaskBridge.js";
import { createSessionNoticePort } from "./McpTaskNotice.js";
import type { McpConnectable, McpTransport } from "./records.js";

const CLIENT_NAME = "ai-zen-agents";

export type McpConnectionState = "disconnected" | "connecting" | "connected" | "error";

class McpConnectTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "McpConnectTimeoutError";
  }
}

const CONNECT_TIMEOUT_MS = 60_000;

const IDLE_TIMEOUT_MS: Readonly<Record<McpTransport, number>> = {
  stdio: 30 * 60 * 1000,
  http: 5 * 60 * 1000,
  sse: 5 * 60 * 1000,
};

export interface McpToolDef {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly execution?: {
    readonly taskSupport?: "forbidden" | "optional" | "required";
  };
}

export interface McpResourceDef {
  readonly uri: string;
  readonly name: string;
  readonly description?: string;
  readonly mimeType?: string;
}

export interface McpSkillDef {
  readonly uri: string;
  readonly frontmatter: Readonly<Record<string, unknown>>;
  readonly resources: readonly McpSkillFileDef[] | "dynamic";
}

export interface McpSkillFileDef {
  readonly uri: string;
  readonly digest: string;
  readonly size: number;
}

export interface McpServerManifest {
  readonly tools: readonly McpToolDef[];
  readonly resources: readonly McpResourceDef[];
  readonly skills: readonly McpSkillDef[];
}

interface ConnectionEntry {
  readonly key: string;
  readonly cwd: string;
  readonly name: string;
  state: McpConnectionState;
  client?: Client;
  transport?: Transport;
  manifest?: McpServerManifest;

  pending?: Promise<void>;

  idleTimer?: ReturnType<typeof setTimeout>;
  readonly idleMs: number;

  cancelled: boolean;

  taskBridge?: McpTaskBridge;
}

export type McpConnectionDeps = Pick<App, "versions" | "sessions" | "forms" | "log" | "translator">;

export class McpConnections {
  private readonly entries = new Map<string, ConnectionEntry>();

  private readonly elicitation: McpElicitation;

  constructor(private readonly app: McpConnectionDeps) {
    this.elicitation = new McpElicitation(app);
  }

  private get t(): Translator {
    return this.app.translator.t;
  }

  get size(): number {
    return this.entries.size;
  }

  withElicitationSession<T>(
    client: object | undefined,
    session_id: string | undefined,
    run: () => Promise<T>,
  ): Promise<T> {
    return this.elicitation.withSession(client, session_id, run);
  }

  state(cwd: string, name: string): McpConnectionState {
    return this.entries.get(keyOf(cwd, name))?.state ?? "disconnected";
  }

  private connectedEntry(cwd: string, name: string): ConnectionEntry | undefined {
    const entry = this.entries.get(keyOf(cwd, name));
    return entry?.state === "connected" ? entry : undefined;
  }

  manifestOf(cwd: string, name: string): McpServerManifest | undefined {
    return this.connectedEntry(cwd, name)?.manifest;
  }

  clientOf(cwd: string, name: string): Client | undefined {
    return this.connectedEntry(cwd, name)?.client;
  }

  taskBridgeOf(cwd: string, name: string): McpTaskBridge | undefined {
    const entry = this.connectedEntry(cwd, name);
    if (entry === undefined || entry.client === undefined) {
      return undefined;
    }
    if (entry.taskBridge !== undefined) return entry.taskBridge;

    try {
      entry.taskBridge = new McpTaskBridge({
        client: entry.client,
        server: name,
        log: this.app.log,
        port: createSessionNoticePort(this.app.sessions, this.app.log, this.t),
        elicitation: (session_id, params) => this.elicitation.answer(session_id, params, name),
        t: this.t,
      });
    } catch (cause) {
      this.app.log.warn(
        this.t(
          "[mcp] 「{name}」在这条连接上无法承载 MCP 任务（{why}）；它的工具将不带任务支持地被调用",
          {
            name,
            why: describe(cause),
          },
        ),
      );
      return undefined;
    }
    return entry.taskBridge;
  }

  touch(cwd: string, name: string): void {
    const entry = this.connectedEntry(cwd, name);
    if (entry === undefined) return;
    this.clearIdle(entry);
    entry.idleTimer = this.scheduleIdle(entry);
  }

  async connect(cwd: string, server: McpConnectable): Promise<McpServerManifest> {
    const key = keyOf(cwd, server.id);
    const existing = this.entries.get(key);

    if (
      existing !== undefined &&
      existing.state === "connected" &&
      existing.manifest !== undefined
    ) {
      this.touch(cwd, server.id);
      return existing.manifest;
    }

    if (
      existing !== undefined &&
      existing.state === "connecting" &&
      existing.pending !== undefined
    ) {
      await existing.pending;
      const manifest = this.entries.get(key)?.manifest;
      if (manifest === undefined) {
        throw new Error(
          this.t(
            "无法连接 MCP 服务器「{server}」：并发的建连请求返回时未提供清单，请再次调用 load_mcp",
            { server: server.id },
          ),
        );
      }
      return manifest;
    }

    const entry: ConnectionEntry = {
      key,
      cwd,
      name: server.id,
      state: "connecting",
      idleMs: IDLE_TIMEOUT_MS[server.transport],
      cancelled: false,
    };
    entry.pending = this.doConnect(entry, server);
    this.entries.set(key, entry);

    try {
      await this.withConnectTimeout(entry, entry.pending, CONNECT_TIMEOUT_MS);

      if (entry.cancelled || entry.state === "disconnected") {
        throw this.cancelledError(server.id);
      }
      if (entry.manifest === undefined) {
        throw new Error(
          this.t("已连接 MCP 服务器「{server}」，但本次连接未返回清单", { server: server.id }),
        );
      }
      return entry.manifest;
    } catch (cause) {
      entry.state = entry.cancelled ? "disconnected" : "error";
      entry.pending = undefined;
      throw cause;
    }
  }

  async disconnect(cwd: string, name: string): Promise<void> {
    await this.disconnectKey(keyOf(cwd, name));
  }

  async disconnectAll(): Promise<void> {
    await Promise.all([...this.entries.keys()].map((key) => this.disconnectKey(key)));
  }

  private async disconnectKey(key: string): Promise<void> {
    const entry = this.entries.get(key);
    if (entry === undefined || entry.state === "disconnected") return;

    entry.cancelled = true;
    this.clearIdle(entry);

    await this.closeBridgeQuietly(entry);
    await this.closeQuietly(entry.client, entry.transport);

    entry.state = "disconnected";
    entry.client = undefined;
    entry.transport = undefined;
    entry.manifest = undefined;
    entry.pending = undefined;
    entry.idleTimer = undefined;
  }

  private cancelledError(server_id: string): Error {
    return new Error(
      this.t("连接 MCP 服务器「{server}」已取消：连接过程中被断开，使用时将重新连接", {
        server: server_id,
      }),
    );
  }

  private async withConnectTimeout(
    entry: ConnectionEntry,
    pending: Promise<void>,
    timeoutMs: number,
  ): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        reject(
          new McpConnectTimeoutError(
            this.t(
              "连接 MCP 服务器「{server}」超时：{timeoutMs}ms 内未建立连接，请检查其传输配置（command / url / headers）",
              { server: entry.name, timeoutMs },
            ),
          ),
        );
      }, timeoutMs);
      timer.unref?.();
    });

    try {
      await Promise.race([pending, timeout]);
    } catch (cause) {
      if (cause instanceof McpConnectTimeoutError) {
        await this.disconnectKey(entry.key).catch((cleanupCause: unknown) => {
          this.app.log.warn(
            this.t("[mcp] 清理超时连接「{name}」失败：{why}", {
              name: entry.name,
              why: describe(cleanupCause),
            }),
          );
        });
      }
      throw cause;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  private async doConnect(entry: ConnectionEntry, server: McpConnectable): Promise<void> {
    const transport = this.createTransport(server);
    const client = new Client(
      { name: CLIENT_NAME, version: this.app.versions.sdk },

      { capabilities: { elicitation: { form: {} } } },
    );

    await client.connect(transport);

    client.setRequestHandler("elicitation/create", async (request) =>
      this.elicitation.answer(this.elicitation.currentSession(client), request.params, server.id),
    );

    const manifest = await this.collectManifest(client, server.id);

    if (entry.cancelled) {
      await this.closeQuietly(client, transport);
      throw this.cancelledError(server.id);
    }

    this.attachTransportHandlers(entry, transport, server.id);

    entry.client = client;
    entry.transport = transport;
    entry.manifest = manifest;
    entry.state = "connected";
    entry.pending = undefined;
    entry.idleTimer = this.scheduleIdle(entry);
  }

  private async collectManifest(client: Client, server_id: string): Promise<McpServerManifest> {
    const capabilities = client.getServerCapabilities();
    const tools: McpToolDef[] = [];
    const resources: McpResourceDef[] = [];
    const skills: McpSkillDef[] = [];

    if (capabilities?.tools) {
      const listed = await this.attempt(
        () => client.listTools(),
        (cause) =>
          this.app.log.warn(
            this.t("[mcp] 列出「{server}」的工具失败：{why}", {
              server: server_id,
              why: describe(cause),
            }),
          ),
      );
      for (const tool of listed?.tools ?? []) {
        const taskSupport = tool.execution?.taskSupport;
        tools.push({
          name: tool.name,
          description: tool.description ?? "",
          inputSchema: (tool.inputSchema ?? {}) as unknown as Record<string, unknown>,
          ...(taskSupport === undefined ? {} : { execution: { taskSupport } }),
        });
      }
    }

    if (capabilities?.resources) {
      const listed = await this.attempt(
        () => client.listResources(),
        (cause) =>
          this.app.log.warn(
            this.t("[mcp] 列出「{server}」的资源失败：{why}", {
              server: server_id,
              why: describe(cause),
            }),
          ),
      );
      for (const resource of listed?.resources ?? []) {
        resources.push({
          uri: resource.uri,
          name: resource.name,
          ...(resource.description === undefined ? {} : { description: resource.description }),
          ...(resource.mimeType === undefined ? {} : { mimeType: resource.mimeType }),
        });
      }
    }

    const skillsClient = new SkillsClient(client, { skipInvalid: true });
    if (skillsClient.supported) {
      const listing = await this.attempt(
        () => skillsClient.list(),
        (cause) =>
          this.app.log.warn(
            this.t("[mcp] 列出「{server}」的技能失败：{why}", {
              server: server_id,
              why: describe(cause),
            }),
          ),
      );
      if (listing !== undefined) {
        for (const skill of listing.skills) {
          skills.push({
            uri: skill.uri,
            frontmatter: skill.frontmatter,
            resources: skill.resources,
          });
        }
        if (listing.invalid.length > 0) {
          this.app.log.warn(
            this.t("[mcp] 「{server}」提供的技能中 {count} 条无效：{entries}", {
              server: server_id,
              count: listing.invalid.length,
              entries: listing.invalid
                .map((item) => `${item.uri ?? `<#${item.index}>`}（${item.reason}）`)
                .join("、"),
            }),
          );
        }
      }
    }

    return { tools, resources, skills };
  }

  private async attempt<T>(
    run: () => Promise<T>,
    onError: (cause: unknown) => void,
  ): Promise<T | undefined> {
    try {
      return await run();
    } catch (cause) {
      onError(cause);
      return undefined;
    }
  }

  private attachTransportHandlers(
    entry: ConnectionEntry,
    transport: Transport,
    server_id: string,
  ): void {
    const previousOnClose = transport.onclose;
    transport.onclose = () => {
      previousOnClose?.();
      this.markDisconnected(entry);
    };
    const previousOnError = transport.onerror;
    transport.onerror = (error: Error) => {
      previousOnError?.(error);
      this.app.log.warn(
        this.t("[mcp] 与「{server}」之间的传输出错：{why}", {
          server: server_id,
          why: describe(error),
        }),
      );
    };
  }

  private markDisconnected(entry: ConnectionEntry): void {
    if (entry.state !== "connected") return;
    this.app.log.warn(this.t("[mcp] MCP 服务器「{name}」已断开", { name: entry.name }));
    this.clearIdle(entry);
    entry.state = "disconnected";
    entry.client = undefined;
    entry.transport = undefined;
    entry.manifest = undefined;

    void this.closeBridgeQuietly(entry);
  }

  private async closeBridgeQuietly(entry: ConnectionEntry): Promise<void> {
    const bridge = entry.taskBridge;
    if (bridge === undefined) return;
    entry.taskBridge = undefined;
    try {
      await bridge.close();
    } catch (cause) {
      this.app.log.warn(
        this.t("[mcp] 关闭「{name}」的任务会话失败：{why}", {
          name: entry.name,
          why: describe(cause),
        }),
      );
    }
  }

  private createTransport(server: McpConnectable): Transport {
    if (server.transport === "stdio") {
      if (server.command === undefined || server.command === "") {
        throw new Error(
          this.t(
            "MCP 服务器「{server}」的传输方式为 stdio，但未配置 command：无法连接该服务器，请在配置中补充「command」",
            { server: server.id },
          ),
        );
      }
      return new StdioClientTransport({
        command: server.command,
        args: [...(server.args ?? [])],
        env: server.env === undefined ? undefined : { ...server.env },
      });
    }

    if (server.url === undefined || server.url === "") {
      throw new Error(
        this.t(
          "MCP 服务器「{server}」的传输方式为 {transport}，但未配置 url：无法连接该服务器，请在配置中补充「url」",
          { server: server.id, transport: server.transport },
        ),
      );
    }
    const requestInit =
      server.headers === undefined ? undefined : { headers: { ...server.headers } };
    return server.transport === "sse"
      ? new SSEClientTransport(new URL(server.url), { requestInit })
      : new StreamableHTTPClientTransport(new URL(server.url), { requestInit });
  }

  private async closeQuietly(client?: Client, transport?: Transport): Promise<void> {
    try {
      await client?.close();
    } catch (cause) {
      this.app.log.warn(this.t("[mcp] 关闭 MCP client 失败：{why}", { why: describe(cause) }));
    }
    try {
      await transport?.close();
    } catch (cause) {
      this.app.log.warn(this.t("[mcp] 关闭 MCP transport 失败：{why}", { why: describe(cause) }));
    }
  }

  private scheduleIdle(entry: ConnectionEntry): ReturnType<typeof setTimeout> | undefined {
    if (entry.idleMs <= 0) return undefined;
    const timer = setTimeout(() => {
      void this.disconnectKey(entry.key);
    }, entry.idleMs);

    timer.unref?.();
    return timer;
  }

  private clearIdle(entry: ConnectionEntry): void {
    if (entry.idleTimer === undefined) return;
    clearTimeout(entry.idleTimer);
    entry.idleTimer = undefined;
  }
}

export function keyOf(cwd: string, name: string): string {
  return `${resolve(cwd)}\u0000${name}`;
}
