export type McpTransport = "stdio" | "http" | "sse";

export type McpLayer = "workspace" | "workspaceAiZen" | "workspaceAgents" | "user" | "userAgents";

export const MCP_LAYERS = [
  "workspace",
  "workspaceAiZen",
  "workspaceAgents",
  "user",
  "userAgents",
] as const satisfies readonly McpLayer[];

export const MCP_WRITABLE_LAYERS: readonly McpLayer[] = ["workspaceAiZen", "user"];

export interface McpServer {
  readonly id: string;

  readonly transport?: McpTransport;

  readonly disabled?: boolean;
  readonly description?: string;
  readonly command?: string;
  readonly args?: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
  readonly url?: string;
  readonly headers?: Readonly<Record<string, string>>;

  readonly oauth?: Readonly<Record<string, unknown>>;
}

export type McpConnectable = McpServer & { readonly transport: McpTransport };

export interface McpEntry {
  readonly server: McpServer;
  readonly layer: McpLayer;

  readonly path: string;
}

export type McpRejectReason = "not-writable" | "not-found" | "unreadable";

export type McpWriteResult =
  | { readonly ok: true; readonly path: string }
  | {
      readonly ok: false;
      readonly reason: McpRejectReason;
      readonly path: string;

      readonly message: string;
    };
