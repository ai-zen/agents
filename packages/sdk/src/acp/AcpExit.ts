/**
 * ACP 那个出口：这台 App 在 stdio 上说 ACP v2（JSON-RPC 2.0，一行一条）。
 *
 * 它与 tRPC/ws 那个出口并列，两者都是这台 App 的入口而不是它的主人：`acpExit()` 交给 `App.install`
 * 的是一颗插件，插件在 `install` 里只调用 `app.provide("acp", …)` 登记这个服务，真正的起停在
 * `App.start()` 与 `App.stop()` 的最后一步（`Modules.start` / `Modules.close`）。
 *
 * 为什么 ACP 那一层不认识这条出口的接线：`AcpAgent` 手里只有 `AcpHost` 那四个方法（按过程名查、改、
 * 订，以及版本号），而这里交给它的是 `hostDispatchOf(app)` —— 同一个进程里那张过程表的调用口。所以
 * ACP 这一趟没有 ws 客户端、不读发现文件、也不写发现文件：它自己就是一台完整的 App。
 *
 * 两条 stdio 纪律（`TRD.md` §17.1）：stdout 上只有 ACP 帧，日志一律走 stderr（`app.log`）；因此这一份
 * 的默认 `io` 用 `process.stdout` 写帧、`process.stdin` 读帧，而一行日志都不往 stdout 写。
 */
import { Readable } from "node:stream";

import { ndJsonStream, type Stream } from "@agentclientprotocol/sdk/experimental/v2";

import type { App } from "../app/App.js";
import type { Plugin } from "../app/Plugin.js";
import { hostDispatchOf } from "../link/dispatch.js";
import { AcpAgent } from "./agent.js";

/** 这一出口的两头：默认是 `process.stdin` 与 `process.stdout`，用例可以换一对内存流省掉一次真 spawn */
export interface AcpStdio {
  /**
   * 写一笔到对端，并且等这一笔真的写出去才交回：stdout 是管道，不等就会在一次大答复上把内存堆起来
   * （NDJSON 写的是整帧，对端又读得慢）。
   */
  readonly write: (chunk: Uint8Array) => Promise<void>;
  /** 读对端发过来的那一头；它结束（stdin EOF）就是这条 ACP 连接的结束 */
  readonly read: ReadableStream<Uint8Array>;
}

export interface AcpExitOptions {
  /** 写一行日志的去处：缺省 `app.log`（`AppDeps.log`，宿主交的是 `stderrLog`） */
  readonly log?: (line: string) => void;
  /** 替掉 `process.stdin` / `process.stdout` 的一对内存流 */
  readonly io?: AcpStdio;
}

/**
 * 挂在根上的那一个服务：`app.acp`。
 *
 * `start()` 由 `App.start()` 的最后一步叫，`close()` 由 `App.stop()` 的最后一步叫 —— 这与 `upgrades`
 * 那一颗的 `start()` / `close()` 是同一处两个口（`app/Modules.ts` 的 `Modules.start` 与 `Modules.close`）。
 */
export class AcpExit {
  private agent: AcpAgent | undefined;
  private stream: Stream | undefined;
  /** 那一条 stdio 连接的整个一生：`agent.serve()` 交回的那一句，stdin 结束时解开 */
  private serving: Promise<void> | undefined;

  constructor(
    private readonly app: App,
    private readonly options: AcpExitOptions = {},
  ) {}

  /**
   * 把这一台 App 接到 stdio 上。
   *
   * 这里**不 await `agent.serve()`**：`App.start()` 还要继续把控制权交回给调用方（命令行那一层要接着
   * 等 stdio 结束），因此这一趟只把连接起起来，那一句存在 {@link closed} 上让别人等。
   */
  async start(): Promise<void> {
    const dispatch = hostDispatchOf(this.app);
    const agent = new AcpAgent(dispatch, () => this.app.versions.host);
    const io = this.options.io ?? processStdio();
    const stream = ndJsonStream(
      new WritableStream<Uint8Array>({
        write: (chunk) => io.write(chunk),
      }),
      io.read,
    );
    this.agent = agent;
    this.stream = stream;
    this.serving = agent.serve(stream);
  }

  /** 这一条 stdio 连接的一生：对端关掉 stdin（或者这条流自己收场）时解开 */
  get closed(): Promise<void> {
    return this.serving ?? Promise.resolve();
  }

  /**
   * 停这一个出口。
   *
   * 正常那一趟这里几乎不用做事：对端先关了 stdin，因此 `agent.serve()` 已经返回过。如果这台 App 是被
   * 别的路径叫停的（不是 stdio 结束），那么 `agent.serve()` 还在等那一条连接 —— 这时把写的这一头关掉，
   * 对端因此看到这条流结束，等的人也就散了；不关的话 `App.stop()` 会停在一个等不到结果的 promise 上。
   */
  async close(): Promise<void> {
    const stream = this.stream;
    this.stream = undefined;
    if (stream !== undefined) await stream.writable.close().catch(() => undefined);
    await this.serving?.catch(() => undefined);
  }
}

/**
 * 这一颗插件：`app.acp` 与 ACP 出口一起装上、一起消失。
 *
 * 它不注册任何过程（`app.routes.register` 一格都不用它）：ACP 是把已有的过程折成另一套协议说出去，
 * 没有哪一条过程只属于它。
 */
export function acpExit(options: AcpExitOptions = {}): Plugin {
  return {
    id: "acp",
    install(app: App): void {
      const service = new AcpExit(app, options);
      app.provide("acp", () => service);
      // `install` 只做登记（`App.ts` 的 install 那一段）：起流、读 stdin 都在 `AcpExit.start()` 里，
      // 因为 `App.start()` 之前装上的东西还不算这台 App 起好了
    },
  };
}

/** 默认那一对 stdio：`process.stdout` 写帧、`process.stdin` 读帧 */
function processStdio(): AcpStdio {
  return {
    write: (chunk) =>
      new Promise<void>((flushed) => {
        process.stdout.write(chunk, () => flushed());
      }),
    read: Readable.toWeb(process.stdin) as ReadableStream<Uint8Array>,
  };
}
