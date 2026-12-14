/**
 * 宿主自己那一件事：关掉这台进程（`host.shutdown`）。
 *
 * 它在宿主这一层、不在 SDK：SDK 不知道「进程」是什么，它只有 `app.stop()`（那一趟是
 * `sessions.closeAll()` → `modules.close()`：先把每一段活着的会话收尾，再让各模块收自己的尾 —— 断 MCP
 * 连接是 `mcp` 那一模块的 `close()` 做的事，核心不认识它的名字）。真正要收尾的东西在宿主手里 ——
 * ws 服务、发现文件、库，以及 `process.exit`。旧版的同一件事在
 * `reference/agents/packages/host/src/app.ts:679-800`（`requestRestart` / `requestShutdown` /
 * `stop` / `shutdown`）。
 *
 * **升级那一路不在这里**：`host.upgrade` 归 `upgrades` 那一模块（`../plugins/upgrades/`，`TRD.md` §9 的
 * 那一行自带「版本 pin、registry 询问、退出码」）。这一层只剩它做不了的那一半 —— 「以升级为理由退」这个
 * 动作本身：模块判完、写完 pin，用 {@link HostLifecycle.requestUpgradeExit} 请这台进程按它给的码退。
 * 分工与原样一致：模块说「请以 75 退」，收尾与 `process.exit` 在宿主这一侧。
 */
import type { App } from "../app/App.js";
import { clearHostFile } from "../server/HostFile.js";
import type { Handler } from "../server/trpc.js";
import type { HostPaths } from "./paths.js";

/**
 * 收尾与退出。
 *
 * 「收尾只做一次」靠 {@link stopping} 那一格：第二次调用拿到的是同一句 promise，而不是从头再拆一遍已经
 * 拆掉的东西 —— 几条来路（`host.shutdown`、升级那一颗的退出请求、信号）各自排在事件循环上，先到的那一句
 * 做，后到的那一句等。
 */
export class HostLifecycle {
  /** 在途的那一次收尾 */
  private stopping?: Promise<void>;
  /**
   * 退出只走一次。`process.exit()` 之后本来也不会有第二句，这一格让「幂等」在进程外也测得出来：
   * 两条来路各排一个 `setImmediate`，收尾是同一句 promise，退出却只该有一个码。
   */
  private exited = false;

  constructor(private readonly deps: HostLifecycleDeps) {}

  /**
   * 收尾：先停监听、再让根收尾、然后清运行期文件、最后关库。
   *
   * 次序的理由：停监听排在最前，是为了「关掉」这件事一开始就不再接新连接；`app.stop()` 排在清文件之前，
   * 是为了库还开着的时候把该收的收完（会话收尾与各模块的 `close()`，那里面包括 MCP 的连接与它起的子进程，
   * 以及 `upgrades` 那一模块对 pin 的去留判定）；库排在最后关，退出那一刻没有谁还在往里写。
   *
   * 库与配置只关不删：`host.shutdown` 不顺手删任何东西。
   */
  stop(): Promise<void> {
    const inflight = this.stopping;
    if (inflight !== undefined) return inflight;

    const stopping = this.shutdown();
    this.stopping = stopping;
    return stopping;
  }

  /**
   * 正常关闭的最后一句：`host.shutdown` 接的就是它。
   *
   * 退出推后一拍（`setImmediate`）：此刻那次调用的答复还在写回的路上，而收尾会先把这个进程的连接断掉、
   * 库关掉。答复没出去就断的话，客户端只看得到「连不上了」，而它本来该拿到的是 `{ accepted: true }`。
   * 连着的客户端会被收尾断掉，这是一台机器一个宿主的意思 —— 关的就是这一台。
   *
   * 收尾没做完也要退（`1`）：留着这个进程只会占着端口，而它已经不服务了。
   */
  requestShutdown(): void {
    this.exitAfterStop(0, 1, "Shutdown");
  }

  /**
   * 「按这个码退」的最后一句：`upgrades` 那一模块的退出请求接的就是它（`host.upgrade` 写完 pin 才走到
   * 这里）。码由那一侧给（`plugins/upgrades/Upgrades.ts` 的 `UPGRADE_EXIT_CODE`，75）—— pin 上写的是
   * 「下一拍跑哪一版」，而这里只负责让这台进程让开端口与库，让启动方式去读它。
   *
   * 退出的时机与理由同 {@link requestShutdown}：答复先出去，退出码换成它给的那一个。收尾没做完也照退
   * （同一个码，不是 `1`）：pin 已经写上，而拉起那一侧要的正是这个进程让开。
   */
  requestUpgradeExit(code: number): void {
    this.exitAfterStop(code, code, "Upgrade shutdown");
  }

  /** 退出码只交一次：几路请退（`host.shutdown`、升级那一颗、信号）都经过这里 */
  private exitOnce(code: number): void {
    if (this.exited) return;
    this.exited = true;
    this.deps.exit(code);
  }

  /**
   * 两条来路共用的一趟：推后一拍 → 收尾 → 退出。
   *
   * 推后一拍的理由见 {@link requestShutdown}（答复先出去）。收尾失败时写一行、照旧退 —— 留着这个进程只
   * 会占着端口，而它已经不服务了；码由调用方定：正常关闭是 `1`（这一趟没做成），升级那一路是它给的那个
   * （pin 已经写上，拉起那一侧要的正是「让开」）。
   */
  private exitAfterStop(code: number, failureCode: number, what: string): void {
    setImmediate(() => {
      void this.stop().then(
        () => this.exitOnce(code),
        (error: unknown) => {
          this.deps.log(`${what} did not complete: ${describeFailure(error)}`);
          this.exitOnce(failureCode);
        },
      );
    });
  }

  /** {@link stop} 的那一遍收尾。只有 {@link stop} 调它，于是它一辈子只跑一次 */
  private async shutdown(): Promise<void> {
    const { paths, app } = this.deps;

    // ① 停监听：不再接新连接，连着的这几条也断掉
    await this.deps.stopListening();
    // ② 根收尾（`App.settle()`）：先把每一段活着的会话收尾（`Sessions.closeAll`），再让各模块收自己
    // 的尾（`Modules.close`）—— MCP 的连接就是 `mcp` 那一模块的 `close()` 断的，升级 pin 的去留就是
    // `upgrades` 那一模块的 `close()` 判的。这一步不许绕过：留着不断，stdio 起的那几个子进程与 HTTP 的
    // 长连接就没人收，而那半截回答也没落库
    await app.stop();
    // ③ 清发现文件：留着它，下一个进程会以为这一台还在服务，于是谁也不起
    clearHostFile(paths.hostFile);
    // ④ 关库：退出之前把 WAL 合回主库，不删任何一份数据
    this.deps.closeStore();
  }
}

/**
 * 这一层要的那几格：根、数据根下那几个位置、停监听、关库，以及那一下退出与一行日志。
 * 由 `serve` 接上（服务是它起的、库是它开的、进程是它这个），这一层因此不必知道
 * `WebSocketServer` 长什么样、库是什么。
 */
export interface HostLifecycleDeps {
  readonly app: App;
  readonly paths: HostPaths;
  /**
   * 停监听：断掉连着的客户端、关掉 ws 服务。由 `serveHost` 接上（服务是它起的），
   * 这一层因此不必知道 `WebSocketServer` 长什么样。
   */
  readonly stopListening: () => Promise<void>;
  /** 关库。退出之前把 WAL 合回主库；库与配置一个字节都不动 */
  readonly closeStore: () => void;
  /** 进程退出的那一下：正常关闭给 `0`，升级那一路给那一侧给的码（75） */
  readonly exit: (code: number) => void;
  readonly log: (line: string) => void;
}

/** 一条生命周期的四格装好，交给 `serveHost` */
export function createHostLifecycle(deps: HostLifecycleDeps): HostLifecycle {
  return new HostLifecycle(deps);
}

/**
 * 这一条过程在宿主这一侧的实现：`host.shutdown` 只递一句「请」（收尾与退出在
 * {@link HostLifecycle.requestShutdown} 里）。
 *
 * 名字与出参形状以 SDK 那张表为准（`packages/sdk/src/link/coreProcedures.ts` 的 `hostProcedures`）：
 * 这里盖掉的是同名的那一格，值由路由器的 `.output()` 再校验一遍。
 *
 * 升级那一条不在这张表里：它归 `upgrades` 那一模块（`../plugins/upgrades/procedures.ts`），由那一颗在
 * `app.routes.register` 登记，`listen` 那一处并进路由器。
 */
export function lifecycleHandlers(lifecycle: HostLifecycle): Record<string, Handler> {
  return {
    "host.shutdown": () => {
      lifecycle.requestShutdown();
      return { accepted: true };
    },
  };
}

/** `HostError` 的 `message` 已经是成品句子；其余取 `message`，再不然就是那个值变成的一句话 */
function describeFailure(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}
