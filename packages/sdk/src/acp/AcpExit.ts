/**
 * ACP 那个出口：这台 App 在 stdio 上说 ACP v2（JSON-RPC 2.0，一行一条）。
 *
 * 它与 tRPC/ws 那个出口并列，两颗都是这台 App 自己持有的服务而不是它的主人：`acpExit()` 交给
 * `App.install` 的是一颗插件，插件在 `install` 里只调用 `app.provide("acp", …)` 登记这个服务。
 *
 * 为什么 ACP 那一层不认识这条出口的接线：`AcpAgent` 手里只有 `AcpServices` 那几格（哪几格、为什么是
 * 服务而不是按过程名调，见 `./services.js`），而这里交给它的是这台 App 上那几个域本身。ACP 这一趟
 * 没有 ws 客户端、不读发现文件、也不写发现文件：它自己就是一台完整的 App。
 *
 * 门是 {@link AcpExit.attach} 开的，不是 `start()` 开的：这台 App 上同时挂着两颗出口，而
 * `App.start()` 会把每个挂上的服务都叫一遍（`app/Modules.ts` 的 `Modules.start`）—— 若由 `start()`
 * 独占 `process.stdin`，`agents-host serve` 那一趟也会顺带读起 ACP 的帧。
 *
 * 两条 stdio 纪律（`TRD.md` §17.1）：stdout 上只有 ACP 帧，日志一律走 stderr（`app.log`）；因此这一层
 * 一个字节都不往 stdout 写，写帧的去处由 {@link AcpStdio} 交进来。
 */
import { ndJsonStream } from "@agentclientprotocol/sdk/experimental/v2";

import type { App } from "../app/App.js";
import type { Plugin } from "../app/Plugin.js";
import { assetBytesOf, uploadAsset } from "../asset/upload.js";
import { HostError } from "../link/hostError.js";
import { listModels } from "../models/catalog.js";
import { AcpAgent } from "./agent.js";
import { Remote } from "./Remote.js";
import type { AcpServices } from "./services.js";

/** 这一出口的两头：默认是 `process.stdin` 与 `process.stdout`，用例可以换一对内存流省掉一次真 spawn */
export interface AcpStdio {
  /**
   * 写一笔到对端，并且等这一笔真的写出去才交回：stdout 是管道，不等就会在一次大答复上把帧截断
   * （NDJSON 写的是整帧，对端又读得慢）。
   */
  readonly write: (chunk: Uint8Array) => Promise<void>;
  /** 读对端发过来的那一头；它结束（stdin EOF）就是这条 ACP 连接的结束 */
  readonly read: ReadableStream<Uint8Array>;
}

/** 一条 ACP 连接：`closed` 在它收场时解开（对端关掉 stdin，或者这一端把它拆了） */
export interface AcpConnection {
  readonly closed: Promise<void>;
  /** 拆这一条：只拆它自己，别的连接与这台 App 都不动 */
  close(): Promise<void>;
}

/**
 * 挂在根上的那一个服务：`app.acp`。
 *
 * 它持着这台 App 上还开着的每一条 ACP 连接，`close()` 由 `App.stop()` 的最后一步叫
 * （`app/Modules.ts` 的 `Modules.close`）—— 与 `upgrades` 那一颗的 `close()` 是同一个口。每来一条连接
 * 就 {@link AcpExit.attach} 一次，因此一根 App 上可以同时开着几条，一条收场只拆它自己。
 */
export class AcpExit {
  private readonly connections = new Set<Connection>();
  /** 线上那几条（`openRemote` 开的那几道口子），按连接 id —— `acp.frame` 凭它把一帧送进去 */
  private readonly remote = new Map<string, Remote>();
  private closed = false;

  constructor(private readonly app: App) {}

  /**
   * 在这根 stdio 上接一条 ACP 连接，交回它的那一格 `closed`。
   *
   * 每一条连接一套自己的 `AcpAgent`（连接里的状态全在它身上：订了哪几段会话、问出去的表单、每一个
   * 工具调用发到哪一档），共享的只有那几个域（`AcpServices`）。因此两条连接互不影响：一条
   * 收场（对端关掉 stdin）它自己从这一格里出去，别的连接与这台 App 都还开着。
   *
   * 这里会出什么错：这台 App 已经收尾了（`close()` 走过）之后再叫会抛 —— 那一刻之后起的连接没人收，
   * 叫 `App.stop()` 的那一侧也等不到它。
   */
  attach(io: AcpStdio): AcpConnection {
    return this.connect(io);
  }

  /**
   * 给线上开一道口子（`acp.attach` 那一格）：编辑器那一头在另一个进程里，帧经两条过程进出
   * （见 `./Remote.js`）。
   *
   * 它与 `attach` 开的那一条是同一种连接 —— 交回的是同一个 `AcpConnection`，仍归这一台出口收尾。
   *
   * 这里会出什么错：同一串 `connectionId` 已经在开时抛 —— 两处抢同一串会把彼此的帧喂混。
   */
  openRemote(connectionId: string): Remote {
    if (this.remote.has(connectionId)) {
      throw new HostError(
        "invalid-params",
        "acp-connection-taken",
        `这台 App 上已经有一条 ACP 连接叫「${connectionId}」：换一串 id 再连`,
      );
    }
    const remote = new Remote((io) => this.connect(io));
    this.remote.set(connectionId, remote);
    // 这一条收场（对端断了、或者 App 收了尾）就把那一串 id 腾出来：那之后同一个 id 再挂上来是一条新
    // 连接，而 `acp.frame` 打那个 id 拿到的是它而不是一个已经完事的
    const forget = (): void => {
      this.remote.delete(connectionId);
    };
    void remote.closed.then(forget, forget);
    return remote;
  }

  /**
   * 把编辑器发来的一帧喂给那一条线上连接（`acp.frame` 那一格）。
   *
   * 这里会出什么错：这个 id 上没有连接时抛 `not-found` —— 订阅还没到、或者那一条已经收场了。
   */
  deliverRemote(connectionId: string, frame: string): void {
    const remote = this.remote.get(connectionId);
    if (remote === undefined) {
      throw new HostError(
        "not-found",
        "acp-connection-missing",
        `这台 App 上没有叫「${connectionId}」的 ACP 连接：那一条已经收场，或者 acp.attach 还没挂上来`,
      );
    }
    remote.deliver(frame);
  }

  /**
   * 收这一个出口：把还开着的每一条连接都拆掉。
   *
   * 这是 `App.stop()` 停谁、等谁的答案：停的是这一格里那几条，等的是它们各自的 `serve()` 收场 —— 少了
   * 这一步，对端没关 stdin 的那一条会让 `App.stop()` 停在一个永远不来的 promise 上。
   */
  async close(): Promise<void> {
    this.closed = true;
    await Promise.all([...this.connections].map((one) => one.close()));
  }

  /** 一条新连接：只建它、把它记进收尾那一格（`openRemote` 与 `attach` 共用这一处） */
  private connect(io: AcpStdio): Connection {
    if (this.closed) {
      throw new Error("Cannot attach an ACP connection: this exit is already closed with the app");
    }
    const connection = new Connection(this.app, io);
    this.connections.add(connection);
    // 一条连接自己收场（对端关掉 stdin）就从这一格里出去：留着它，收尾那一趟会去拆一条已经结束的连接
    const forget = (): void => {
      this.connections.delete(connection);
    };
    void connection.closed.then(forget, forget);
    return connection;
  }
}

/**
 * 一条 stdio 连接：一套 `AcpAgent` 与它自己那条 NDJSON 流。
 *
 * 两条连接各自一份这个对象，因此「拆一条」在这一层就是「叫停这一条的 `AcpAgent`」。
 */
class Connection implements AcpConnection {
  readonly closed: Promise<void>;
  private readonly agent: AcpAgent;

  constructor(app: App, io: AcpStdio) {
    this.agent = new AcpAgent(servicesOf(app));
    const stream = ndJsonStream(
      new WritableStream<Uint8Array>({
        write: (chunk) => io.write(chunk),
      }),
      io.read,
    );
    this.closed = this.agent.serve(stream);
  }

  /**
   * 拆这一条：叫 SDK 把这条连接关掉，`serve()` 那一句随之解开。
   *
   * 为什么不是关掉写的这一头：`serve()` 等的是 SDK 手上那条连接收场（它读的是另一端），
   * 写的这一头关了它不知道 —— 对端没关 stdin 时 `App.stop()` 就会停在一个永远不来的 promise 上。
   *
   * 那一句的失败不往外抛：收尾是把剩下的连接一条条拆掉，已经自己收场的那一条拆不动，也不该
   * 让其余几条留在机器上。
   */
  async close(): Promise<void> {
    this.agent.shutdown();
    await this.closed.catch(() => undefined);
  }
}

/**
 * 这台 App 上，ACP 这一层要调的那几格：域本身（`app.sessions` / `app.workspaces` / `app.forms`），
 * 加上素材与文本模型那两件事（`asset/upload.ts` 的 `uploadAsset` / `assetBytesOf`、
 * `models/catalog.ts` 的 `listModels` —— 那两件事本来就是那个域的函数，没有一个「素材服务」类）。
 *
 * 一条连接一份这个对象，而它里面那几格指向的仍是同一批域：连接之间共享（这正是「同一段会话在两条
 * 连接上看到的是同一份」的来路）。
 */
function servicesOf(app: App): AcpServices {
  return {
    versions: app.versions,
    sessions: app.sessions,
    workspaces: app.workspaces,
    assets: {
      upload: (input) => uploadAsset(app, input),
      bytesOf: (assetId) => assetBytesOf(app, assetId),
    },
    forms: app.forms,
    textModels: () => listModels(app),
  };
}

/**
 * 这一颗插件：`app.acp` 与 ACP 出口一起装上、一起消失。
 *
 * 它不注册任何过程（表上那两条 `acp.attach` / `acp.frame` 在核心表上，`acp/procedures.ts`）：ACP 是把
 * 已有的过程折成另一套协议说，没有哪一条过程只属于它。
 */
export function acpExit(): Plugin {
  return {
    id: "acp",
    install(app: App): void {
      app.provide("acp", () => new AcpExit(app));
      // `install` 只做登记（`App.ts` 的 install 那一段）：接哪一条连接由 `AcpExit.attach()` 说了算，
      // 因为在那之前 `App.start()` 还没把设置、配置与定义读进来
    },
  };
}
