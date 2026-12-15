/**
 * 升级这一模块的服务：`app.upgrades`（`TRD.md` §9 的 `upgrades` 那一行）。
 *
 * 那一行写着它自带三样东西：**版本 pin、registry 询问、退出码**。这一份就是那三样，一件不落：
 *
 * - **验「这一版拿得到」**：磁盘上已经是它（就地换过的形状：桌面端、docker、`npm i -g`），或者 registry
 *   上有这个号（`npx` 拉起的那一份永不变化，只有 registry 说得出这个号在不在）。两条判据的顺序与理由
 *   照旧（`reference/agents/packages/host/src/modules/update/service.ts:44-80`）；
 * - **pin 的去留**：`<数据根>/v2/run/next-version.json` 说的是「下一拍该跑哪一版」。宿主自己不拉起自己，
 *   所以这件事只能记在磁盘上，由启动方式去读（`host/versionPin.ts`）。三处判据：升级那一刻写、收尾
 *   那一刻按理由决定留不留、起来那一刻「正跑着的这一版就是 pin 上那一版」就把过期的清掉；
 * - **退出码** {@link UPGRADE_EXIT_CODE}：以「我要换一版」为理由退出，`sysexits.h` 的 `EX_TEMPFAIL`（75）。
 *
 * **它不自己退进程。** 退出是宿主的动作（`process.exit` 在 `packages/host/src/cli.ts` 那一侧），这一层只说「请以这个
 * 码退」—— {@link UpgradesDeps.requestExit} 那一格。旧形状就是这套分工（`runHostCli` 把生命周期的退出
 * 能力交给 `lifecycleHandlers`），搬进来之后一格没变：收尾（停监听、`app.stop()`、清发现文件、关库）仍
 * 归宿主，这一层只管「这一版拿不拿得到、pin 上写什么、退的时候用什么码」。
 *
 * 装包与拉起都不在这里：宿主不 re-exec 自己，也不碰 npm。那一侧读 pin、按 pin 拉那一版的代码在
 * `server-client/ensureHost.ts`（`agents-host acp` 拉起宿主的那一处）。
 */
import type { App } from "../../app/App.js";
import { clearVersionPin, readVersionPin, writeVersionPin } from "../../host/versionPin.js";
import { HostError } from "../../link/hostError.js";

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

/**
 * 这一格要的东西。四样里有两样不是「根上的域」：pin 落在哪儿（宿主位置）、退出怎么请（宿主的进程），
 * 所以这里不走 `Pick<App, …>`，由插件入口把这几格装好交进来 —— 与 `HostLifecycleDeps` 同一个形状。
 */
export interface UpgradesDeps {
  /**
   * `<数据根>/v2/run/next-version.json`。这一格由插件入口从数据根算出来（`host/paths.ts` 的 `pathsFor`
   * 是那个位置的**唯一**出处）：根上那一位（`Paths`）只说数据根在哪儿，pin 的位置是宿主位置
   *（`HostPaths`）多出来的一格，模块不复写那一段拼接。
   */
  readonly versionPinFile: string;
  /** 磁盘上正跑着的这一份是哪一版：`app.versions.host`（构建期烘进来的常量，运行期读不到盘） */
  readonly installedVersion: () => string;
  /**
   * 写好了 pin 之后请求宿主以升级为由退出（码是 {@link UPGRADE_EXIT_CODE}）。宿主自己决定怎么退：真宿主
   * 是「先收尾、再 `process.exit(75)`」，排在这一次答复之后。
   */
  readonly requestExit: (code: number) => void;
  /**
   * 问 registry 有没有这个号；网络不通、404 都回 false。
   * 那一趟的出网与它那一句日志都由根上那两格给（{@link registryHasVersion} 收的是根的两格），
   * 所以这里没有第四格「往哪儿写日志」。
   */
  readonly registryHas: (version: string) => Promise<boolean>;
}

/**
 * 升级那一段的三件事：验「拿得到」、写 pin、请宿主退出；外加 pin 的两个去留时刻（起来、收尾）。
 *
 * 一处只做一次：`upgrade()` 是**唯一**写 pin 的地方，`start()` / `close()` 是**唯一**清 pin 的地方 ——
 * 三处各写一遍的话，「pin 上写着什么」与「这一趟为什么退」迟早对不上，而那种分叉不报错，只是下一次
 * 启动跑的还是老版本。
 */
export class Upgrades {
  /**
   * 这一趟收尾是「以升级为理由」：pin 的去留只听这一格 —— 有值就不清。在 {@link upgrade} 写完 pin 之后、
   * 请宿主退出之前立起来，只立不清（{@link close} 不带理由时并不抹掉它）：
   * 「先到的那一句没有理由」吞不掉「后来那句有理由」。
   */
  private upgrading?: string;

  constructor(private readonly deps: UpgradesDeps) {}

  /**
   * 起来那一拍（`Modules.start()`，`App.start()` 的最后一步）：正跑着的这一份就是 pin 上写的那一版时，
   * 把这条 pin 清掉 —— 那一趟升级已经完成。
   *
   * 不清的话，这条 pin 会在下一次启动时误导启动方式 —— 它会照着它把同一版再拉一遍。这一条只在「真的
   * 起来了一版」之后判：宿主发现别的进程正在服务时（`serve` 那一支）本进程没在跑任何一版，那一趟连根都
   * 没造，走不到这里。
   */
  start(): void {
    const pin = readVersionPin(this.deps.versionPinFile);
    if (pin?.version === this.deps.installedVersion()) clearVersionPin(this.deps.versionPinFile);
  }

  /**
   * 收尾那一拍（`Modules.close()`，`App.stop()` 的最后一步）：pin 的去留只看 {@link upgrading}。
   *
   * 正常关闭要清 —— 留着它，启动方式会照着老 pin 把服务重新启动；升级那一路留着 —— 那条 pin 正是要让
   * 启动方式读到的。
   */
  close(): void {
    if (this.upgrading === undefined) clearVersionPin(this.deps.versionPinFile);
  }

  /**
   * `host.upgrade` 那一格：验「这一版拿得到」→ 写 pin → 交回回执 → 请宿主退出。
   *
   * 不成立就报错而**不退出** —— 把「这一版不存在」挡在弄死服务之前（旧版同一套，
   * `modules/update/service.ts:43-80`）。出参那一格 `restarting: true` 是字面量：交回它就等于说
   * 「这台进程随后就退」，调用方别指望这条连接还活着。
   *
   * 次序（写 pin → 回执 → 退出请求）：见下面那三行注释；反过来的话，启动方式可能在 pin 还不存在的那一刻
   * 就把服务启动，于是它拉起的还是老版本。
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

    // ① pin 先落盘：反过来的话，启动方式可能在 pin 还不存在的那一刻就把服务启动，于是它拉起的还是老版本
    writeVersionPin(this.deps.versionPinFile, {
      version,
      requestedAt: new Date().toISOString(),
    });
    // ② 这一趟收尾是「以升级为理由」：pin 留着（`close()` 那一格照着它判）
    this.upgrading ??= version;
    // ③ 这是「请」，不是「做」：真正启动新版的是启动方式。退出排在这一次答复之后 —— 宿主那一侧把它推后
    // 一拍（`HostLifecycle.requestUpgradeExit` 的 `setImmediate`），此刻那条答复还在写回的路上
    this.deps.requestExit(UPGRADE_EXIT_CODE);

    return { version, restarting: true };
  }
}

/**
 * registry 上有没有这个号。
 *
 * 网络不通与 404 是同一个结论（这一版拿不到），所以都不抛，只记一句 —— 抛出去会把一次「升不上去」
 * 变成一次「宿主内部出错」，而前者客户端要按 `not-found` / `version-not-available` 说清是哪一段没成。
 */
export async function registryHasVersion(
  version: string,
  app: Pick<App, "fetch" | "log">,
): Promise<boolean> {
  const url = `${REGISTRY}/${version}`;
  try {
    const response = await app.fetch(url);
    return response.ok;
  } catch (error) {
    // 网络不通与 404 是同一个结论（这一版拿不到），都只记一句、不抛
    app.log.warn(`Cannot reach the registry for "${url}": ${describeFailure(error)}`);
    return false;
  }
}

/** `HostError` 的 `message` 已经是成品句子；其余取 `message`，再不然就是那个值变成的一句话 */
function describeFailure(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}
