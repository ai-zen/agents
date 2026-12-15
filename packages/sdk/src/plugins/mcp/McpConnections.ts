/**
 * MCP 的连接：一台服务器在一个目录里只有一条连接，断开、超时、失败都只影响那一台。
 *
 * 这是旧版 `McpConnectionManager` 搬进新架构的那一半 —— 逐条对照过，改动只有三处，其余照搬：
 *
 * 1. **键从「服务器名」变成「(目录, 服务器名)」**。旧版是「按目录一个 Scope、Scope 持有一份连接表」
 *    （旧版 `host/src/app.ts:565-572` 的注释与 `scope/plugins/mcp/elicitation.ts:4-11`：「一个工作目录
 *    一份，那段目录下所有会话共用同一台 MCP 连接」），表在 Scope 上、键只有名字；新仓没有 Scope，
 *    表搬到根上，于是名字单独不再是身份 —— 两个项目各配一台同名的 `github`，它们是两条连接。
 *    目录按 `resolve()` 归一（相对路径、结尾斜杠），不做 `realpath`：那要多一次 IO，而「同一个目录
 *    两种写法」在宿主的调用点里不出现。
 * 2. **超时改为常量**。旧版两个超时都是构造入参（`McpConnectionManager.ts:51,60` 的缺省值），
 *    今天没有第二个调用方要改它们，写死在文件里比留一个没人传的参数诚实。
 * 3. **elicitation 接回来了**：连上去声明 `elicitation: { form: {} }` 能力、接住 `elicitation/create`，
 *    把服务器那份 `requestedSchema` 转成宿主那一张表挂在发起这次调用的那段会话下
 *    （{@link McpElicitation}）；任务那一格是反过来的一条：每条连接挂一个 {@link McpTaskBridge}，
 *    清单里的 `execution.taskSupport` 原样带出来（旧版 `McpConnectionManager.ts:299` 同一处）。
 *    声明里只写 `form`：`url` 那一档要「显示域名、征得同意、打开浏览器」，本仓没有那个交互面。
 *    **不做 `versionNegotiation`**：见下一段。
 *
 * 「不做 `versionNegotiation`」这一句的代价落在 {@link McpConnections.doConnect} 那一行 `new Client`
 * 上：第二参数没给，缺省就是 `versionNegotiation: 'legacy'`（`@modelcontextprotocol/client` 的
 * `DEFAULT_VERSION_NEGOTIATION_MODE`，`dist/public-*.mjs:2180`），于是握手永远是 `initialize` 那一套、
 * `getProtocolEra()` 永远回 `'legacy'`。后果分两种服务器：只讲 2026-07-28 那一代的连不上（它不认
 * `initialize`，回 `-32601`，建连当场失败，连清单都拿不到）；两代都讲的连成 legacy，任务能力那一格
 * 按 2025 那一代的 `capabilities.tasks` 读。现代协议那一档的任务要落到 {@link McpTaskBridge} 的 v2
 * 分支，得先有协商到 modern 的连接，再补包里要的那一格 `rawDispatch` —— 后者 SDK 今天没有口，理由
 * 写在 {@link McpConnections.taskBridgeOf} 的注释里。
 *
 * 任务桥为什么按连接挂、并且是**惰性**建：一台连接只有一个 client，而适配器在 client 上是独占的
 * （`ext-tasks/dist/client/sdk-client-adapter.js` 那个 `adaptedClients`），所以桥与连接同生共死 ——
 * 断连、运行期掉线、空闲超时三条收尾都要 `close()` 掉它。建连时就建则会把「这台服务器能不能走
 * 任务」变成「能不能连上」的一部分：适配器在某些服务器上会当场抛（比如现代协议那一档要
 * `rawDispatch`，本仓没给），那时这台服务器的每一把工具都调不动了。惰性建 + 见错降级（见
 * {@link McpConnections.taskBridgeOf}）让那种服务器照旧按「当场结果」那一条路走。
 *
 * 三件事照旧版：**建连失败把原错误抛给调用方**（重试策略不在这一层，旧版 `:36-37`）；
 * **同一条连接不许建两份**（并发的那一次挂在前一次那个 promise 上，旧版 `:127-135`）；
 * **建连超时**（旧版 `:44-51`：没有上限时配错的 SSE / HTTP 端点会让 `load_mcp` 永久挂起）。
 *
 * 这里会出什么错：把连接或清单挂到工具实例、来源对象的构造参数上。装配一次造一把工具，工具活多久
 * 不确定，而连接是「按目录一次」的 —— 抄一份进去就有第二份真话，配置改了、连接断了都不同步。
 * 所以本类只由根持有，工具每次用的时候从根上现取。
 */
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
import { McpElicitation, currentElicitationSession } from "./McpElicitation.js";
import { McpTaskBridge } from "./McpTaskBridge.js";
import { createSessionNoticePort } from "./McpTaskNotice.js";
import type { McpConnectable, McpTransport } from "./records.js";

/** 出网时对外自称的名字（旧版 `shared/clientInfo.ts:12-13`）；版本取这台宿主编进来的那一个 */
const CLIENT_NAME = "ai-zen-agents";

/** 一台连接的状态（旧版 `types/index.ts:382` 的同一组） */
export type McpConnectionState = "disconnected" | "connecting" | "connected" | "error";

/**
 * 建连超时的那一个失败。
 *
 * 它带着自己的名字，是因为 {@link McpConnections.withConnectTimeout} 要判「这一次是超时还是别的失败」
 * —— 超时那一路要把建到一半的连接收掉，别的失败由调用方自己处置。判据不能压在句子内容上：
 * 句子是会改的（这一版刚从英文换成中文），改一次就把「收掉半成品」这条行为悄悄改坏了，而没有任何
 * 一条用例会红。
 */
class McpConnectTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "McpConnectTimeoutError";
  }
}

/**
 * 建连超时（毫秒，旧版 `McpConnectionManager.ts:51` 的同一个数）。
 *
 * 没有上限时，配错的 SSE / HTTP 端点会让 `load_mcp` 永久挂起（SSE 在服务端不发响应头时尤其如此，
 * fetch 只对建链有兜底，对「连上了但永不回话」没有）。到点即断开并抛错。
 */
const CONNECT_TIMEOUT_MS = 60_000;

/**
 * 空闲超时（毫秒，旧版 `McpConnectionManager.ts:60-64` 的同一张表）：stdio 起的是子进程，留久一点；
 * HTTP / SSE 那边多一点是别人的连接，收得紧一些。到点断开，下一次用时重建（懒连）。
 */
const IDLE_TIMEOUT_MS: Readonly<Record<McpTransport, number>> = {
  stdio: 30 * 60 * 1000,
  http: 5 * 60 * 1000,
  sse: 5 * 60 * 1000,
};

/**
 * 清单里的一把工具：`tools/list` 那三格，外加任务那一格。
 *
 * `execution.taskSupport` 是这次调用要不要提议成任务的唯一依据（旧版 `types/index.ts:462-467` 的
 * 同一格）：服务器没声明就是「没声明」，不填一个最像的值 —— `forbidden` 与「什么都没说」在桥那一侧
 * 是同一条路（不提议），但清单是给人看的事实，替服务器说话就是把话说错了。
 */
export interface McpToolDef {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly execution?: {
    readonly taskSupport?: "forbidden" | "optional" | "required";
  };
}

/** 清单里的一个资源 */
export interface McpResourceDef {
  readonly uri: string;
  readonly name: string;
  readonly description?: string;
  readonly mimeType?: string;
}

/**
 * 清单里的一个技能（MCP Skills 扩展，旧版 `types/index.ts:440-449` 的同一份）。
 *
 * `resources` 原样带着：技能的内容仍走 `resources/read`，附属文件的 uri 必须一起交出去 ——
 * 模型读到正文里的 `references/x.md`，要拿它换成一条真正能读的 uri。
 */
export interface McpSkillDef {
  readonly uri: string;
  readonly frontmatter: Readonly<Record<string, unknown>>;
  readonly resources: readonly McpSkillFileDef[] | "dynamic";
}

/** 技能的一个附属文件（`skills/list` 的条目原样） */
export interface McpSkillFileDef {
  readonly uri: string;
  readonly digest: string;
  readonly size: number;
}

/**
 * 一台服务器连上之后交出来的清单（旧版 `types/index.ts:424-430`）。
 *
 * 没有 `prompts`：旧版收它、`load_mcp` 从不回报它，收一份用不上的东西只是给「清单」多加一格。
 */
export interface McpServerManifest {
  readonly tools: readonly McpToolDef[];
  readonly resources: readonly McpResourceDef[];
  readonly skills: readonly McpSkillDef[];
}

/** 一条连接的账。字段就地改，不整条换 —— 换一份就有两个对象各自说着这台服务器的状态 */
interface ConnectionEntry {
  readonly key: string;
  readonly cwd: string;
  readonly name: string;
  state: McpConnectionState;
  client?: Client;
  transport?: Transport;
  manifest?: McpServerManifest;
  /** 正在建的那一次：并发来的第二个调用方挂在它上面，不另起一条 */
  pending?: Promise<void>;
  /** 空闲超时那一个计时器（`unref` 过：它不该把进程留住） */
  idleTimer?: ReturnType<typeof setTimeout>;
  readonly idleMs: number;
  /** 建连途中被 `disconnect()` / `disconnectAll()` 取消：回来之后不许把连接写活 */
  cancelled: boolean;
  /** 这一条连接上的任务桥；第一次有人要用它的时候才建（见 {@link McpConnections.taskBridgeOf}） */
  taskBridge?: McpTaskBridge;
}

/**
 * 本域从根上拿的那几格：握手时自报的版本号、会话域（任务终态要投进发起那次调用的那段会话、
 * elicitation 那张表也挂在它下面）、表单域（服务器反过来问人的那张表落在它上面），以及日志。
 *
 * `sessions` 与 `forms` 只在这里的 {@link McpConnections.taskBridgeOf} 与建连那一处现读：服务是
 * 安装时造的，而会话域与表单域存在得更早（`App` 的构造里），两件事不冲突 —— 取的是对象本身，
 * 不是它的快照。
 */
export type McpConnectionDeps = Pick<App, "versions" | "sessions" | "forms" | "log">;

/**
 * 连接表：一台服务器一个目录一条连接。
 *
 * 只有模块那份服务持有一份（`app.mcp` 的 `connections`，`plugins/mcp/Mcp.ts`）。这一段没有任何
 * 「谁在用」的概念 —— 谁要连接就问它，
 * 它按「(目录, 服务器名)」找到那一条或者现建一条。两次装配要的是同一条连接，靠的就是这一个。
 */
export class McpConnections {
  private readonly entries = new Map<string, ConnectionEntry>();
  /** 服务器反过来问人那一件事：按那本账找会话，把表挂上去，按三态交回去 */
  private readonly elicitation: McpElicitation;

  constructor(private readonly app: McpConnectionDeps) {
    this.elicitation = new McpElicitation(app);
  }

  /** 现在账上有几条（连着的、连不上的、正在建的都算）—— 只给自验与排查看 */
  get size(): number {
    return this.entries.size;
  }

  /** 这台服务器在这个目录里是什么状态；没见过的就是 `disconnected` */
  state(cwd: string, name: string): McpConnectionState {
    return this.entries.get(keyOf(cwd, name))?.state ?? "disconnected";
  }

  /** 连着的清单；没连着、或者断了之后就是空 —— 清单与连接同生共死（旧版 `:478-508`） */
  manifestOf(cwd: string, name: string): McpServerManifest | undefined {
    const entry = this.entries.get(keyOf(cwd, name));
    if (entry === undefined || entry.state !== "connected") return undefined;
    return entry.manifest;
  }

  /** 连着的客户端；`call_mcp_tool` 每次都现取（不许把 client 抄进工具实例） */
  clientOf(cwd: string, name: string): Client | undefined {
    const entry = this.entries.get(keyOf(cwd, name));
    if (entry === undefined || entry.state !== "connected") return undefined;
    return entry.client;
  }

  /**
   * 这一条连接上的任务桥；没连着、或者这一条连接担不起任务时就是 `undefined`。
   *
   * 惰性建的：第一次有人要它的时候才把适配器套到 client 上（理由见文件头第 3 条）。
   *
   * 建不起来时留一行并交回 `undefined`，**不往上抛**：适配器只在「现代协议那一代 + 服务器声明了
   * `io.modelcontextprotocol/tasks` 扩展」这一格上要 `rawDispatch` 与 `v2RequestFraming` 两格
   * （`ext-tasks/dist/client/sdk-client-adapter.js:257-259` 的 `TypeError`），本仓给不出来。
   * 给不出来的原因在 SDK 那一侧：`@modelcontextprotocol/client` 只有 `request()` 一条发请求的口，
   * 它把每一份应答先交给「协商出来那一代」的编解码器，现代那一代对 `resultType: "task"` 当场判成
   * `Unsupported result type 'task'`（`dist/src-*.mjs:3991-3997` 的 `decodeResult`），原始 result
   * 一步都到不了调用方；`tasks/get` 这种 `resultType: "complete"` 的应答过得了，`tools/call` 交回
   * 任务句柄的那一份过不了。绕开它就得自己发 JSON-RPC 并自己对上 id，那是一条没有 SDK 参与的通道，
   * 这一层不做。
   *
   * 这一格今天其实走不到：这条连接的握手停在 2025 那一代（见文件头第 3 条），而包判 v2 的判据是
   * `client.getProtocolEra() === 'modern'`（`sdk-client-adapter.js:27-40` 的
   * `clientTaskCapabilities`），所以生成档只可能是 `v1`（服务器声明了 `capabilities.tasks`）或者
   * `none`。这行日志留在这儿，是为了将来那一档真到位时失败点不再静默 —— 到那天它说的就是「这一刻
   * 断在哪」。
   *
   * 交回 `undefined` 的后果是 `call_mcp_tool` 走「当场结果」那一条老路 —— 慢调用仍会卡住会话，
   * 但那台服务器的工具至少还能用。
   */
  taskBridgeOf(cwd: string, name: string): McpTaskBridge | undefined {
    const entry = this.entries.get(keyOf(cwd, name));
    if (entry === undefined || entry.state !== "connected" || entry.client === undefined) {
      return undefined;
    }
    if (entry.taskBridge !== undefined) return entry.taskBridge;

    try {
      entry.taskBridge = new McpTaskBridge(
        entry.client,
        name,
        // 桥自己那两行日志与连接表同一个去处（根上那一格）
        this.app.log,
        // 投递口按会话域现造：它只在投递那一下用到，而会话域是根上的活对象
        createSessionNoticePort(this.app.sessions, this.app.log),
        // 任务中途要人填表那一格（2026-07-28 那一代的 `input_required`）：会话 id 由发起那次调用
        // 压在 `applicationContext` 里的那一格带过来，不走按客户端记的那本栈
        (sessionId, params) => this.elicitation.answer(sessionId, params, name),
      );
    } catch (cause) {
      this.app.log.warn(
        `[mcp] "${name}" cannot carry MCP tasks on this connection (${describe(cause)}); ` +
          `its tools are called without task support`,
      );
      return undefined;
    }
    return entry.taskBridge;
  }

  /**
   * 续期：一次真正用到了这条连接，空闲超时就该从这一刻重新算（旧版 `:510-515`）。
   */
  touch(cwd: string, name: string): void {
    const entry = this.entries.get(keyOf(cwd, name));
    if (entry === undefined || entry.state !== "connected") return;
    this.clearIdle(entry);
    entry.idleTimer = this.scheduleIdle(entry);
  }

  /**
   * 连上这台服务器，交回它的清单。已经连着就续期并交回原来那份（不重连、不重拉清单）；
   * 正在连就等那一次 —— **同一条连接不许被两个调用方各建一份**。
   *
   * 失败时把原错误抛给调用方（旧版 `:36-37`）：哪些错值得重试只有调用方知道，这一层不替它猜。
   */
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
          `连不上 MCP 服务器「${server.id}」：同时来的那一次建连回来时没有留下清单，再调一次 load_mcp`,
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
      // 建连期间被 disconnect()/disconnectAll()：不要复活连接
      if (entry.cancelled || entry.state === "disconnected") {
        throw new Error(
          `到 MCP 服务器「${server.id}」的这次建连被取消了：建连途中有人把它断开了，用的时候会重新连`,
        );
      }
      if (entry.manifest === undefined) {
        throw new Error(`连上了 MCP 服务器「${server.id}」，但这一趟它没有交出清单`);
      }
      return entry.manifest;
    } catch (cause) {
      entry.state = entry.cancelled ? "disconnected" : "error";
      entry.pending = undefined;
      throw cause;
    }
  }

  /**
   * 连一批：**一台失败只记一句、跳过那一台**，不拖死这一次发现（更不拖死整台宿主）。
   *
   * 并发地去连，而不是一台接一台：一台挂着的端点要吃满建连超时，十台排成队就是一小时；
   * 各自的超时是各自的上界，加起来不是。失败的那几句在最后一起写 —— 写的时候不抢着来。
   */
  async connectAll(cwd: string, servers: readonly McpConnectable[]): Promise<void> {
    const attempts = servers.map(async (server) => {
      try {
        await this.connect(cwd, server);
        return undefined;
      } catch (cause) {
        return { server, cause };
      }
    });
    const results = await Promise.all(attempts);
    for (const failed of results) {
      if (failed === undefined) continue;
      this.app.log.warn(`[mcp] "${failed.server.id}" in "${cwd}" did not connect: ${describe(failed.cause)}; skipped`);
    }
  }

  /** 断开一台（不影响别的服务器）。断开之后状态回到 `disconnected`、清单一起失效 */
  async disconnect(cwd: string, name: string): Promise<void> {
    await this.disconnectKey(keyOf(cwd, name));
  }

  /** 全断：模块服务那一格 `close()` 做的事（旧版 `McpScopePlugin.dispose()` → `disconnectAll()`） */
  async disconnectAll(): Promise<void> {
    await Promise.all([...this.entries.keys()].map((key) => this.disconnectKey(key)));
  }

  private async disconnectKey(key: string): Promise<void> {
    const entry = this.entries.get(key);
    if (entry === undefined || entry.state === "disconnected") return;

    // `cancelled` 留着：建连中的 await 回来之后要据此放弃写入（旧版 `:484-486`）
    entry.cancelled = true;
    this.clearIdle(entry);
    // 桥在 client 之前收：适配器挂在 client 上，client 先关掉的话它那几格回调就指着一条死连接
    await this.closeBridgeQuietly(entry);
    await this.closeQuietly(entry.client, entry.transport);

    entry.state = "disconnected";
    entry.client = undefined;
    entry.transport = undefined;
    entry.manifest = undefined;
    entry.pending = undefined;
    entry.idleTimer = undefined;
  }

  /** 给建连套上超时：到点即断开并清掉半成品状态（旧版 `:168-200`） */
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
            `连 MCP 服务器「${entry.name}」超时了：等了 ${timeoutMs}ms 还没连上，核一下它的传输配置（command / url / headers）`,
          ),
        );
      }, timeoutMs);
      timer.unref?.();
    });

    try {
      await Promise.race([pending, timeout]);
    } catch (cause) {
      if (cause instanceof McpConnectTimeoutError) {
        // 取消挂着的建连，并清掉它可能建好的资源。清理自己再失败也要留一行：
        // 主错误下面照抛，但「建到一半的东西没清掉」是另一件事
        await this.disconnectKey(entry.key).catch((cleanupCause: unknown) => {
          this.app.log.warn(`[mcp] 清理超时的那条连接 "${entry.name}" 失败：${describe(cleanupCause)}`);
        });
      }
      throw cause;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  /**
   * 真的建一条：建链、按服务器声明的能力问清单、挂断线回调、落账。
   *
   * 只问服务器自己声明了的（旧版 `:275-330`）：没声明 `tools` 就不发 `tools/list`，
   * 少发一个服务器不认的请求，就少一次「它回了 Method not found」。
   */
  private async doConnect(entry: ConnectionEntry, server: McpConnectable): Promise<void> {
    const transport = this.createTransport(server);
    const client = new Client(
      { name: CLIENT_NAME, version: this.app.versions.sdk },
      // 声明的能力就是「服务器可以在调用中途问用户一张表」。只声明 `form`：`url` 那一档要
      // 「显示域名 + 征得同意 + 打开浏览器」，本仓没有那个交互面（旧版
      // `McpConnectionManager.ts:211` 同一句）。第二参数只给这一格，`versionNegotiation` 仍是缺省的
      // `'legacy'`（见文件头第 3 条）
      { capabilities: { elicitation: { form: {} } } },
    );

    await client.connect(transport);

    // 服务器反过来问人：问哪一段会话看那本账（`call_mcp_tool` 与 `read_mcp_resource` 在发请求之前
    // 压进去的那一格），表挂在它下面，答案按三态交回这一条请求。这条路管所有调用 —— 没有任务桥的
    // 那一把（`read_mcp_resource`）、桥建不起来的那条连接、以及 2025 那一代的所有工具调用都从它走
    client.setRequestHandler("elicitation/create", async (request) =>
      this.elicitation.answer(currentElicitationSession(client), request.params, server.id),
    );

    const capabilities = client.getServerCapabilities();
    const tools: McpToolDef[] = [];
    const resources: McpResourceDef[] = [];
    const skills: McpSkillDef[] = [];

    if (capabilities?.tools) {
      try {
        const listed = await client.listTools();
        for (const tool of listed.tools ?? []) {
          // `execution.taskSupport` 原样带出来：桥据此决定这次调用提不提议成任务（旧版
          // `McpConnectionManager.ts:299`）。服务器没声明这一格就是没声明，不补一个 `forbidden`
          const taskSupport = tool.execution?.taskSupport;
          tools.push({
            name: tool.name,
            description: tool.description ?? "",
            inputSchema: (tool.inputSchema ?? {}) as unknown as Record<string, unknown>,
            ...(taskSupport === undefined ? {} : { execution: { taskSupport } }),
          });
        }
      } catch (cause) {
        this.app.log.warn(`[mcp] Failed to list tools for "${server.id}": ${describe(cause)}`);
      }
    }

    if (capabilities?.resources) {
      try {
        const listed = await client.listResources();
        for (const resource of listed.resources ?? []) {
          resources.push({
            uri: resource.uri,
            name: resource.name,
            ...(resource.description === undefined ? {} : { description: resource.description }),
            ...(resource.mimeType === undefined ? {} : { mimeType: resource.mimeType }),
          });
        }
      } catch (cause) {
        this.app.log.warn(`[mcp] Failed to list resources for "${server.id}": ${describe(cause)}`);
      }
    }

    // 技能（MCP Skills 扩展）：服务器在 capabilities 里声明了那个扩展才有得问 —— `supported`
    // 判的就是这一格（外加 `resources`），没声明就一个请求都不发。
    // `skipInvalid`：一条坏条目不该把整台服务器的技能全挡掉（坏的那条由 SDK 丢进 `invalid`）。
    const skillsClient = new SkillsClient(client, { skipInvalid: true });
    if (skillsClient.supported) {
      try {
        const listing = await skillsClient.list();
        for (const skill of listing.skills) {
          skills.push({
            uri: skill.uri,
            frontmatter: skill.frontmatter,
            resources: skill.resources,
          });
        }
        if (listing.invalid.length > 0) {
          this.app.log.warn(
            `[mcp] "${server.id}" served ${listing.invalid.length} invalid skill entr(ies): ` +
              listing.invalid
                .map((item) => `${item.uri ?? `<#${item.index}>`} (${item.reason})`)
                .join(", "),
          );
        }
      } catch (cause) {
        this.app.log.warn(`[mcp] Failed to list skills for "${server.id}": ${describe(cause)}`);
      }
    }

    // 建连期间被取消（启动即退出是正常序列）：关掉刚建好的资源，绝不写活 ——
    // 否则连接会「复活」，stdio 子进程也再没人关
    if (entry.cancelled) {
      await this.closeQuietly(client, transport);
      throw new Error(
        `到 MCP 服务器「${server.id}」的这次建连被取消了：建连途中有人把它断开了，用的时候会重新连`,
      );
    }

    // 断线检测：运行期 transport 关掉时把状态标回 disconnected，免得 `load_mcp` 一直展示过期清单
    // （不做自动重连：重连策略属于上层）。
    const previousOnClose = transport.onclose;
    transport.onclose = () => {
      previousOnClose?.();
      this.markDisconnected(entry);
    };
    const previousOnError = transport.onerror;
    transport.onerror = (error: Error) => {
      previousOnError?.(error);
      this.app.log.warn(`[mcp] Transport error for "${server.id}": ${describe(error)}`);
    };

    entry.client = client;
    entry.transport = transport;
    entry.manifest = { tools, resources, skills };
    entry.state = "connected";
    entry.pending = undefined;
    entry.idleTimer = this.scheduleIdle(entry);
  }

  /** 运行期断线：标记 disconnected 并记一句（只在连着的时候处理，避免重复日志） */
  private markDisconnected(entry: ConnectionEntry): void {
    if (entry.state !== "connected") return;
    this.app.log.warn(`[mcp] MCP server "${entry.name}" disconnected`);
    this.clearIdle(entry);
    entry.state = "disconnected";
    entry.client = undefined;
    entry.transport = undefined;
    entry.manifest = undefined;
    // 这条回调本身在 transport 的 onclose 上：`close()` 是异步的，不能在这里 await
    void this.closeBridgeQuietly(entry);
  }

  /** 收掉这条连接上的桥（断开、掉线两条路共用）：收不掉要留一行，不能装成收掉了 */
  private async closeBridgeQuietly(entry: ConnectionEntry): Promise<void> {
    const bridge = entry.taskBridge;
    if (bridge === undefined) return;
    entry.taskBridge = undefined;
    try {
      await bridge.close();
    } catch (cause) {
      this.app.log.warn(`[mcp] 关闭 "${entry.name}" 的任务会话失败：${describe(cause)}`);
    }
  }

  /**
   * 按配置造一条传输。
   *
   * 三种传输各一条路：stdio 起子进程、http 走 Streamable HTTP（POST + 可选 SSE 流）、
   * sse 走旧版 HTTP+SSE（GET 建流 + POST 发消息）。配置缺了必填那几格就在这里抛 ——
   * 抛在建链之前，比让 SDK 报一句「transport closed」强。
   */
  private createTransport(server: McpConnectable): Transport {
    if (server.transport === "stdio") {
      if (server.command === undefined || server.command === "") {
        throw new Error(
          `MCP 服务器「${server.id}」配成了 stdio，但没写 command：这一条连不上，往它的配置里补一格「command」`,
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
        `MCP 服务器「${server.id}」配成了 ${server.transport}，但没写 url：这一条连不上，往它的配置里补一格「url」`,
      );
    }
    const requestInit =
      server.headers === undefined ? undefined : { headers: { ...server.headers } };
    return server.transport === "sse"
      ? new SSEClientTransport(new URL(server.url), { requestInit })
      : new StreamableHTTPClientTransport(new URL(server.url), { requestInit });
  }

  /** 关闭连接资源（断开 / 取消 / 超时三条路共用）：关不掉要留一行，不能装成关掉了 */
  private async closeQuietly(client?: Client, transport?: Transport): Promise<void> {
    try {
      await client?.close();
    } catch (cause) {
      this.app.log.warn(`[mcp] 关闭 MCP client 失败：${describe(cause)}`);
    }
    try {
      await transport?.close();
    } catch (cause) {
      this.app.log.warn(`[mcp] 关闭 MCP transport 失败：${describe(cause)}`);
    }
  }

  private scheduleIdle(entry: ConnectionEntry): ReturnType<typeof setTimeout> | undefined {
    if (entry.idleMs <= 0) return undefined;
    const timer = setTimeout(() => {
      void this.disconnectKey(entry.key);
    }, entry.idleMs);
    // `unref`：一条空闲的 MCP 连接不该把宿主进程留在世上（旧版 `:527`）
    timer.unref?.();
    return timer;
  }

  private clearIdle(entry: ConnectionEntry): void {
    if (entry.idleTimer === undefined) return;
    clearTimeout(entry.idleTimer);
    entry.idleTimer = undefined;
  }
}

/**
 * 一条连接的键：目录归一之后与服务器名拼在一起。
 *
 * 用 `\u0000` 而不是 `:` 或 `/`：目录里什么字符都可能有，一个只在键里活的字符才切得开。
 * 归一用 `resolve`（相对路径按当前目录展开、去掉结尾斜杠与 `.` 段），不 `realpath`。
 */
export function keyOf(cwd: string, name: string): string {
  return `${resolve(cwd)}\u0000${name}`;
}

