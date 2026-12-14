/**
 * MCP 配置面的那几份形状：一层文件、一台服务器、一次写回的结果。
 *
 * 读出来的与写回去的不是同一份形状的两面：文件里认三个传输别名（`type` / `transport` /
 * `transportType`）、认 `disabled`，而合并出来的清单里一台服务器只有归一过的那一格 `transport`。
 * 所以这里两样都留着，且**停用不另开一格** —— 停用就是这一条上写着 `disabled: true`
 * （旧版 `host/src/modules/config/mcp.ts:254-255` 同一口径），写回时它也是这一格。
 */

/** 传输三种；没写类型时由 `command` / `url` 推出来，两者都没有的那种条目推不出来 */
export type McpTransport = "stdio" | "http" | "sse";

/**
 * 五层文件，由近及远（旧版 `host/src/modules/config/mcp.ts:15-24` 的同一张表）：
 * 项目根 `.mcp.json` → 项目 `.ai-zen/mcp.json` → 项目 `.agents/mcp.json` → 数据根 `mcp.json` →
 * 用户主目录 `~/.agents/mcp.json`。
 */
export type McpLayer = "workspace" | "workspaceAiZen" | "workspaceAgents" | "user" | "userAgents";

/** 那一张表的次序本身：读、合并、层归属、写回都从这一份投影，次序是优先级，不是排版 */
export const MCP_LAYERS: readonly McpLayer[] = [
  "workspace",
  "workspaceAiZen",
  "workspaceAgents",
  "user",
  "userAgents",
];

/**
 * 哪两层由宿主写（旧版 `mcp.ts:26-30` 的 `WRITABLE`）。另外三层要么在别人的仓库里、要么在别的
 * 工具的目录里：替人写那种文件，等于替人改他仓库里的内容。
 */
export const MCP_WRITABLE_LAYERS: readonly McpLayer[] = ["workspaceAiZen", "user"];

/**
 * 一台服务器。
 *
 * `transport` 是可选的，这与旧版的 `McpServerDefinition` 不同：那边把认不出来的填成 `"stdio"`
 * 好让界面有东西可显示。这里留空 —— 「这一条写在这儿，但没有 `type`，也没有 `command` / `url`
 * 可推」本身就是要给人看的事实，填一个最像的值会让它看起来能连。
 */
export interface McpServer {
  /** 文件名里那个键，也是合并与写回认的那一格 */
  readonly id: string;
  /** 推断之后的传输方式；`undefined` 表示推不出来（这一条连不上） */
  readonly transport?: McpTransport;
  /** 停用：仍在清单里、仍占着这个名字，只是不进「现在能用哪些」那一份 */
  readonly disabled?: boolean;
  readonly description?: string;
  readonly command?: string;
  readonly args?: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
  readonly url?: string;
  readonly headers?: Readonly<Record<string, string>>;
  /** OAuth 那一格原样带着（这一版不认识它的内容，配了也连不上 —— `ACCEPTANCE.md` 5.23） */
  readonly oauth?: Readonly<Record<string, unknown>>;
}

/** 进了「现在能用哪些」那一份的那些：传输方式认得出，并且没被停用 */
export type McpConnectable = McpServer & { readonly transport: McpTransport };

/**
 * 一条带层归属的条目：界面要回答的是「这些服务器各写在哪一层的文件里、哪一条被停用了」，
 * 而「现在能连哪些」是另一个问题 —— 停用的那一条在前者里在、在后者里不在
 * （旧版 `mcp.ts:67-77` 说明过为什么这两个问题不能由一份清单回答）。
 */
export interface McpEntry {
  readonly server: McpServer;
  readonly layer: McpLayer;
  /** 这一条写在哪个文件里：重新启用一条读的是它，不是合并之后的那份清单 */
  readonly path: string;
}

/** 写不进去的三种来路：这一层不归宿主写、这一层里没有这个名字、这一层的文件读不出来 */
export type McpRejectReason = "not-writable" | "not-found" | "unreadable";

/**
 * 一次写回的结果。拒是一种结果，不是一次异常：调用方（界面）要能就地显示「这一层不归宿主写」
 * 而宿主继续跑下去，所以这里交回一个值。
 */
export type McpWriteResult =
  | { readonly ok: true; readonly path: string }
  | {
      readonly ok: false;
      readonly reason: McpRejectReason;
      readonly path: string;
      /** 一句成品话：拿到就上屏 */
      readonly message: string;
    };
