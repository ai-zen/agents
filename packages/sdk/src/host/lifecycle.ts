/**
 * 宿主自己那两件事：关掉这台进程（`host.shutdown`），以及「以升级为理由」关掉它（`host.upgrade`）。
 *
 * 两条都在这一层，不在 SDK：SDK 不知道「进程」是什么，它只有 `app.stop()`（那一趟是
 * `sessions.closeAll()` → `modules.close()`：先把每一段活着的会话收尾，再让各模块收自己的尾 —— 断 MCP
 * 连接是 `mcp` 那一模块的 `close()` 做的事，核心不认识它的名字）。真正要收尾的东西在宿主手里 ——
 * ws 服务、发现文件、升级 pin、库，以及 `process.exit`。旧版的同一件事在
 * `reference/agents/packages/host/src/app.ts:679-800`
 * （`requestRestart` / `requestShutdown` / `stop` / `shutdown`）。
 *
 * 升级只有一段，就是旧版的「第 ② 段」（`reference/agents/packages/host/src/modules/update/service.ts:26-41`
 * 那张三段分工）：验「这一版拿得到」→ 写 pin → 以升级为理由退出。**装包与拉起不在这里** —— 宿主不
 * re-exec 自己，也不碰 npm；那一侧读 pin、按 pin 拉那一版。本仓的这一侧是 `../server-client/ensureHost.ts`
 * （`agents-host acp` 拉起宿主的那一处），旧版同一侧在
 * `reference/agents/packages/client/src/connection.ts:34-47`、`:472`、`:522-523`。
 */
import type { App } from "../app/App.js";
import { clearHostFile } from "../server/HostFile.js";
import type { Handler } from "../server/trpc.js";
import { HostError } from "../shared/hostError.js";
import type { HostPaths } from "./paths.js";
import { clearVersionPin, writeVersionPin } from "./versionPin.js";

/**
 * 「我要升级，请按新那一版重拉我」这个退出码，取 `sysexits.h` 的 `EX_TEMPFAIL`（75，「稍后再试」）：
 * 不与常见错误码撞，也不落在 shell 的 128+N 信号段里。与旧版同一个数
 * （`reference/agents/packages/host/src/app.ts:82`），客户端那一侧照它认。
 */
export const UPGRADE_EXIT_CODE = 75;

/**
 * 这个包自己的名字。两处要用：registry 上那一格，以及拉起那一侧按 pin 装包时的坐标
 * （`ensureHost.ts` 的 `npx -y <包>@<版本>`）。写两遍迟早只改一处，于是升级会去装一个名字错的包。
 */
export const HOST_PACKAGE = "@ai-zen/agents-host";

/**
 * registry 上这个包的那一格。`<包名>/<版本>` 是一个具体版本的元数据，2xx 即「这个号在」——
 * 不问 dist-tag、也不做 semver 比较：挑版本是客户端的事（旧版同一句，
 * `modules/update/service.ts:12`）。
 */
const REGISTRY = `https://registry.npmjs.org/${HOST_PACKAGE}`;

/** 一个具体的版本号：三段数字，可带预发布或构建后缀。范围（`^2.0.0`）与 tag（`latest`）都不认 */
const VERSION = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;

export interface HostLifecycleDeps {
  readonly app: App;
  readonly paths: HostPaths;
  /** 磁盘上那一份（现读）的版本 */
  readonly installedVersion: () => string;
  /**
   * 停监听：断掉连着的客户端、关掉 ws 服务。由 `serveHost` 接上（服务是它起的），
   * 这一层因此不必知道 `WebSocketServer` 长什么样。
   */
  readonly stopListening: () => Promise<void>;
  /** 关库。退出之前把 WAL 合回主库；库与配置一个字节都不动 */
  readonly closeStore: () => void;
  /** 问 registry 有没有这个号；网络不通、404 都回 false */
  readonly registryHas: (version: string) => Promise<boolean>;
  /** 进程退出的那一下：正常关闭给 `0`，升级那一路给 {@link UPGRADE_EXIT_CODE} */
  readonly exit: (code: number) => void;
  readonly log: (line: string) => void;
}

/**
 * 收尾与升级。
 *
 * 「收尾只做一次」靠 {@link stopping} 那一格：第二次调用拿到的是同一句 promise，而不是从头再拆
 * 一遍已经拆掉的东西 —— 两条来路（`host.shutdown` / `host.upgrade` / 信号）各自排在事件循环上，
 * 先到的那一句做，后到的那一句等。
 */
export class HostLifecycle {
  /**
   * 在途的那一次收尾。
   */
  private stopping?: Promise<void>;
  /**
   * 这一趟收尾是「以升级为理由」：在 {@link requestRestart} 里、调 {@link stop} 之前立起来。
   * pin 的去留只听这一格 —— 有值就不清。值是升到的那一版（pin 上写的就是它）。
   *
   * 只立不清：{@link stop} 不带理由时不会把已经立起来的这一格抹掉，所以「先到的那一句没有理由」
   * 吞不掉「后来那句有理由」。
   */
  private upgrading?: string;
  /**
   * 退出只走一次。`process.exit()` 之后本来也不会有第二句，这一格让「幂等」在进程外也测得出来：
   * 两条来路各排一个 `setImmediate`，收尾是同一句 promise，退出却只该有一个码。
   */
  private exited = false;

  constructor(private readonly deps: HostLifecycleDeps) {}

  /**
   * 收尾：先停监听、再让根收尾、然后清运行期文件、最后关库。
   *
   * 次序的理由：停监听排在最前，是为了「关掉」这件事一开始就不再接新连接；`app.stop()` 排在清文件
   * 之前，是为了库还开着的时候把该收的收完（会话收尾与各模块的 `close()`，那里面包括 MCP 的连接与
   * 它起的子进程）；库排在最后关，退出那一刻没有谁还在往里写。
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
   * 退出推后一拍（`setImmediate`）：此刻那次调用的答复还在写回的路上，而收尾会先把这个进程的连接
   * 断掉、库关掉。答复没出去就断的话，客户端只看得到「连不上了」，而它本来该拿到的是
   * `{ accepted: true }`。连着的客户端会被收尾断掉，这是一台机器一个宿主的意思 —— 关的就是这一台。
   *
   * 收尾没做完也要退（`1`）：留着这个进程只会占着端口，而它已经不服务了。
   */
  requestShutdown(): void {
    setImmediate(() => {
      void this.stop().then(
        () => this.exitOnce(0),
        (error: unknown) => {
          this.deps.log(`Shutdown did not complete: ${describeFailure(error)}`);
          this.exitOnce(1);
        },
      );
    });
  }

  /**
   * 升级那一路的最后一句（{@link upgrade} 的 `requestRestart` 接的就是它）。
   *
   * 次序是 {@link createHostLifecycle} 那一侧定的：pin 先落盘（`upgrade` 写完才走到这里）、
   * {@link upgrading} 这一格再立起来、最后才请退出。反过来的话就会出现「退出码说升级、pin 说没升」
   * —— 启动方式读到 75 却读不到版本，这一次升级静默失效。
   *
   * 退出的时机与理由同 {@link requestShutdown}：答复先出去，退出码换 {@link UPGRADE_EXIT_CODE}；
   * 收尾没做完也照退，因为 pin 已经写上，而拉起那一侧要的正是这个进程让开端口与库。
   */
  requestRestart(version: string): void {
    this.upgrading ??= version;
    setImmediate(() => {
      void this.stop().then(
        () => this.exitOnce(UPGRADE_EXIT_CODE),
        (error: unknown) => {
          this.deps.log(`Upgrade shutdown did not complete: ${describeFailure(error)}`);
          this.exitOnce(UPGRADE_EXIT_CODE);
        },
      );
    });
  }

  /**
   * 升级的第 ② 段：两条判据验「这一版拿得到」，成立就写 pin 并请宿主退出，不成立就报错而**不退出**
   * —— 把「这一版不存在」挡在弄死服务之前（旧版同一套，`modules/update/service.ts:43-80`）。
   *
   * 判据 A：磁盘上那份已经是目标。就地换过的形状（桌面端、docker、`npm i -g`）里，答案就在磁盘上，
   * 不必再出一次网。判据 B：`npx` 拉起的宿主，它自己那一份永不变化，只有 registry 说得出这个号在不在。
   *
   * 本仓这里有一处与旧版不同：`installedVersion()` 读的是构建期注入的常量（`version.ts`），不是磁盘
   * 上那份 `package.json` —— 本仓的宿主是 rolldown 打成一个 `cli.js`，没有「可以就地换掉的包目录」。
   * 于是判据 A 只在「升到我自己这一版」时成立。
   */
  async upgrade(version: string): Promise<{ version: string; restarting: true }> {
    if (!VERSION.test(version)) {
      throw new HostError(
        "invalid-params",
        "version-invalid",
        `「${version}」不是一个具体的版本号：挑版本是客户端的事，宿主只认一个号`,
        { version },
      );
    }

    const installed = this.deps.installedVersion() === version;
    const available = installed ? true : await this.deps.registryHas(version);

    if (!available) {
      throw new HostError(
        "not-found",
        "version-not-available",
        `「${version}」升不了：registry 上没有它，磁盘上也不是这一版`,
        { version },
      );
    }

    // pin 先落盘、再请退出：反过来的话，启动方式可能在 pin 还不存在的那一刻就把服务启动，于是它
    // 拉起的还是老版本
    writeVersionPin(this.deps.paths.versionPinFile, {
      version,
      requestedAt: new Date().toISOString(),
    });
    // 这是「请」，不是「做」：真正启动新版的是启动方式
    this.requestRestart(version);

    return { version, restarting: true };
  }

  /** 退出码只交一次：两路请退（`host.shutdown` 与信号、或两条 `host.shutdown`）都经过这里 */
  private exitOnce(code: number): void {
    if (this.exited) return;
    this.exited = true;
    this.deps.exit(code);
  }

  /** {@link stop} 的那一遍收尾。只有 {@link stop} 调它，于是它一辈子只跑一次 */
  private async shutdown(): Promise<void> {
    const { paths, app } = this.deps;

    // ① 停监听：不再接新连接，连着的这几条也断掉
    await this.deps.stopListening();
    // ② 根收尾（`App.settle()`）：先把每一段活着的会话收尾（`Sessions.closeAll`），再让各模块收自己
    // 的尾（`Modules.close`）—— MCP 的连接就是 `mcp` 那一模块的 `close()` 断的。这一步不许绕过：
    // 留着不断，stdio 起的那几个子进程与 HTTP 的长连接就没人收，而那半截回答也没落库
    await app.stop();
    // ③ 清发现文件：留着它，下一个进程会以为这一台还在服务，于是谁也不起
    clearHostFile(paths.hostFile);
    // ④ pin 的去留只看 `upgrading`：正常关闭要清（留着它，启动方式会照着老 pin 把服务重新启动），
    // 升级那一路留着 —— 那条 pin 正是要让启动方式读到的
    if (this.upgrading === undefined) clearVersionPin(paths.versionPinFile);
    // ⑤ 关库：退出之前把 WAL 合回主库，不删任何一份数据
    this.deps.closeStore();
  }
}

/** 一条生命周期的四格装好，交给 `serveHost` */
export function createHostLifecycle(deps: HostLifecycleDeps): HostLifecycle {
  return new HostLifecycle(deps);
}

/**
 * 这两条过程在宿主这一侧的实现：`host.shutdown` 只递一句「请」（收尾与退出在
 * {@link requestShutdown} 里），`host.upgrade` 交给 {@link HostLifecycle.upgrade}。
 *
 * 名字与出参形状以 SDK 那张表为准（`packages/sdk/src/api/coreProcedures.ts` 的 `hostProcedures`）：
 * 这里盖掉的是同名的两格，值由路由器的 `.output()` 再校验一遍。
 */
export function lifecycleHandlers(lifecycle: HostLifecycle): Record<string, Handler> {
  return {
    "host.shutdown": () => {
      lifecycle.requestShutdown();
      return { accepted: true };
    },
    "host.upgrade": (input: { version: string }) => lifecycle.upgrade(input.version),
  };
}

/**
 * registry 上有没有这个号。
 *
 * 网络不通与 404 是同一个结论（这一版拿不到），所以都不抛，只记一句 —— 抛出去会把一次「升不上去」
 * 变成一次「宿主内部出错」，而前者客户端要按 `not-found` / `version-not-available` 说清是哪一段没成。
 */
export async function registryHasVersion(
  version: string,
  log: (line: string) => void,
): Promise<boolean> {
  const url = `${REGISTRY}/${version}`;
  try {
    const response = await fetch(url);
    return response.ok;
  } catch (error) {
    log(`Cannot reach the registry for "${url}": ${describeFailure(error)}`);
    return false;
  }
}

/** `HostError` 的 `message` 已经是成品句子；其余取 `message`，再不然就是那个值变成的一句话 */
function describeFailure(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}
