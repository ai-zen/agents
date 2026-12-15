/**
 * 这台机器上那台常驻宿主：读发现文件、探活，不在就在后台拉起一台，再等它把发现文件写出来。
 *
 * 拉起的是同一个数据根；起的是哪一份可执行文件分三种：盘上没有 pin（`run/next-version.json`）时起
 * 本地这一份；盘上有 pin 而它指的不是本地这一份时走 `npx` 把那一版拉下来 —— 宿主自己那一份永不变化，
 * 另一版只有 registry 给得出来；本地这一份根本不在盘上时（发布安装里宿主没随包带）用那一格版本范围
 * （{@link EnsureHostOptions.range}，客户端构建期的 `AGENTS_HOST_RANGE`）走 `npx`。宿主不 re-exec 自己、
 * 也不碰 npm（`../host/lifecycle.ts` 的头一段），所以「读 pin、装、拉起」这三件事只能在这一层。
 *
 * 「本地这一份」具体是哪一份得有人说：本进程不一定起在宿主入口上 —— 命令行与桌面端自己都不是宿主，
 * 它们的 `argv[1]` 是它们自己的入口。所以这一层收一格 `entry`（{@link EnsureHostOptions.entry}）；
 * 不给才按本进程的 `argv[1]` 猜，那一猜只对 ACP 那一路成立。
 *
 * 换一版跨两次进程走完：宿主写下 pin、以 `UPGRADE_EXIT_CODE` 退出；那个码在这里不是「这次拉不起来」，
 * 而是「按 pin 换一版再起」—— 重读 pin 再拉一次，只一次。旧版同一段在
 * `reference/agents/packages/client/src/connection.ts:33-41`、`:472`、`:522-523`。
 *
 * ## 进度只有「阶段」这一档（{@link HostLaunchStage}）
 *
 * 不报百分比、不报字节数：下载器吐的是给人看的话，不是协议，拿它算进度要在某天它换措辞时变成
 * 「一直停在 0%」。所以这里只报「走到哪一步了」，而且只报**这里真的看得见的那几步** ——
 * 屏幕上那一行字因此不会说出一件这一层不知道的事。
 *
 * `connected` 不在这里报：这一层只把宿主拉起来，连上去是调用方的事（`connectHostApi`），谁看得见
 * 那个边界谁报。
 *
 * `signal` 是「用户不想拉了」：中止时把这一趟起的子进程收掉（POSIX 上是整个进程组 —— 只收 `npx`
 * 会留下它已经交出去的宿主），再抛一句说得清的话。不收子进程的「取消」是假的：屏幕上不见了，
 * 后台还在装、还会起来一台。
 */
import { spawn, type ChildProcess } from "node:child_process";
import { closeSync, mkdirSync, openSync, watch } from "node:fs";
import { dirname, join } from "node:path";

import {
  HOST_PACKAGE,
  UPGRADE_EXIT_CODE,
  hostVersion,
  readVersionPin,
  type HostPaths,
} from "../host/index.js";
// 只从 `HostFile.ts` 取，不从 `../server/index.js` 取：那一份入口转的是过程表那一路（`trpc.ts`），
// 一引就把 `@trpc/server` 与 `ws` 拖进客户端这一侧的产物 —— 而这里要的只是发现文件那五格与一次探活
import { isProcessAlive, readHostFile, type HostFileInfo } from "../server/HostFile.js";

/** 拉起宿主时它的 stdout 与 stderr 都进这一份 */
const SPAWN_LOG = "acp-spawn.log";

/**
 * 拉起宿主的阶段（「走到哪一步了」，没有百分比）。
 *
 * 五档对应 PRD 那一句「解析版本 → 下载 → 安装 → 起进程 → 连上」。其中 `downloading` 与
 * `installing` 在 `npx` 那一路是**同一个子进程里的两步**，中间那道边界看不见（要看见就得把 npm 的
 * 输出当协议），所以两档在子进程起来那一刻连着报，后一档的措辞把两步都说进去
 * （`i18n` 那句「下载并安装宿主（首次较慢）…」）—— 屏幕上因此不会出现「已经装到一半」这种我们
 * 不知道的话。盘上已经有那一份时（`entry` 那一档）这两步压根不发生，一档都不报。
 */
export type HostLaunchStage =
  /** 定「起哪一份」：读发现文件、读 pin（`v2/run/next-version.json`），不出网 */
  | "resolving"
  /** `npx` 去 registry 取那一版：从它起来那一刻算 */
  | "downloading"
  /** 取下来的包铺开（与 `downloading` 合在同一个子进程里，边界看不见） */
  | "installing"
  /** 发现文件已经写出来了：宿主进程在跑，剩下的是连上 */
  | "starting"
  /** 连上了。这一档由调用方报（见文件头） */
  | "connected";

export interface HostAt {
  readonly info: HostFileInfo;
  /** 这一次是自己拉起的：EOF 之后它照旧留着服务别的客户端，这里只用来放开引用 */
  readonly spawned?: ChildProcess;
}

export interface EnsureHostOptions {
  /**
   * 宿主那一份可执行入口：本地这一档要再跑一遍的就是它。
   *
   * **这是宿主入口，不是本进程的入口。** 这一档做的是 `node <入口> serve …`，所以交一个别的东西进来，
   * 起出来的就是「那个东西在跑 `serve`」—— 拿一个客户端命令行（`ai` 的 `dist/index.js`）当入口，它在
   * `serve` 底下自己会去连宿主，这台机器上于是多一个听不到端口的进程，而真正的宿主一台都没起。
   *
   * 不给就按本进程的 `argv[1]` 猜。那一猜只对「本进程就起在宿主入口上」这一路成立：ACP 适配进程的
   * 入口正是宿主那一份（`../acp/acp.ts` 起的那个），所以它传不传都一样；命令行与桌面端不走这一猜，
   * 它们自己知道宿主那一份在哪。
   */
  readonly entry?: string;
  /**
   * 宿主那一版的 semver 范围（命令行那一侧是构建期烘进来的 `AGENTS_HOST_RANGE`）：
   * 本地一份都没有的时候用它去 `npx -y @ai-zen/agents-host@<range>`。
   *
   * 次序是 pin → 本地一份 → 这一格：pin 是用户明确要的那一版，本地一份与客户端同一代（开发时就是它），
   * 两样都给不出时才由范围说话。发布安装里客户端是 `npx @ai-zen/cli`、宿主没有随包带，那种安装上
   * `entry` 解析不到，缺了这一格只能回落 `argv[1]` 去起客户端自己。
   */
  readonly range?: string;
  /** 一行一条的去处：拉起、等发现文件、认退出码 75 这几处各说一句。不写就一句都不落 */
  readonly log?: (line: string) => void;
  /**
   * 走到哪个阶段了（{@link HostLaunchStage}）。宿主本来就在跑时一档都不报 —— 那一趟没有「拉起」
   * 这回事，屏幕上不该闪一行进度。
   */
  readonly onStage?: (stage: HostLaunchStage) => void;
  /**
   * 取消：中止时把这一趟起的子进程收掉，这一次拉起以一句「已取消」失败。
   *
   * 只在**等待**的那两处判得见（起子进程之前已中止就一次都不起）。已经起来了的宿主不跟着走：
   * 它服务这一整台机器，取消的只是这一次拉起。
   */
  readonly signal?: AbortSignal;
}

export async function ensureHost(paths: HostPaths, options?: EnsureHostOptions): Promise<HostAt> {
  const entry = options?.entry;
  const log = options?.log;
  const found = readHostFile(paths.hostFile);
  if (found !== undefined && isProcessAlive(found.pid)) return { info: found };

  const first = await launchOnce(paths, options);
  if (first.kind === "ready") return first.at;

  // 那一台是「请按 pin 换一版再起」退掉的。`launchOnce` 定「拉哪一版」在起子进程之前，所以这一下拉
  // 的就是它要的那一版。只重拉一次：再要一次，说明 pin 指的那一版并没有在服务（拉到的不是它，或者它
  // 一上来又写了 pin），再拉就是原地打转，不如把这台机器上发生了什么说清楚。
  log?.(
    `那一台按盘上的 pin 换一版再起（退出码 ${String(UPGRADE_EXIT_CODE)}），再拉一次：数据根「${paths.dataRoot}」`,
  );
  const second = await launchOnce(paths, options);
  if (second.kind === "ready") return second.at;
  throw new Error(
    `起不来宿主：数据根「${paths.dataRoot}」上刚拉起的那一份又要换一版（退出码 ${String(UPGRADE_EXIT_CODE)}），` +
      `却没有留下「${paths.hostFile}」；它的输出在「${join(paths.logs, SPAWN_LOG)}」`,
  );
}

/** 一次拉起的结果：起来了，或者「它请我换一版再起」。真起不来都在 {@link launchOnce} 里抛出去 */
type LaunchOutcome = { readonly kind: "ready"; readonly at: HostAt } | { readonly kind: "upgrade" };

/**
 * 拉一次：定「拉哪一版」→ 起子进程 → 等发现文件。
 *
 * 子进程以 {@link UPGRADE_EXIT_CODE} 退出不算这次拉起失败，交给 {@link ensureHost} 决定要不要再拉
 * 一次；其余退出与根本起不来都当场抛出，并把那一台收掉 —— 留着它只会占着端口与库。
 */
async function launchOnce(paths: HostPaths, options: EnsureHostOptions = {}): Promise<LaunchOutcome> {
  const { entry, log, onStage, signal, range } = options;
  // 盘上那份发现文件可能是上一台留下的（它没走到清文件那一步就没了）：只认 pid 与它不同的那一个。
  // 不认 pid 的话，这一台刚起、发现文件还没写，我们就把上一台那个已经死掉的端口交回去了
  const stale = readHostFile(paths.hostFile)?.pid;
  throwIfAborted(signal, paths);
  // 「起哪一份」在这一拍定下来（读 pin），屏幕上那第一行进度说的就是这件事
  onStage?.("resolving");
  const child = await startHost(paths, entry, range, { log, onStage, signal });
  try {
    const info = await waitForHostFile(paths, child, stale, options);
    return { kind: "ready", at: { info, spawned: child } };
  } catch (cause) {
    if (cause instanceof UpgradeRequested) return { kind: "upgrade" };
    kill(child);
    throw cause;
  }
}

/**
 * 起一个后台子进程。`detached` 是有意的：这条 ACP 连接断了之后，那一台照旧服务别的客户端；它同时也
 * 让 POSIX 上的子进程自成一个进程组，{@link kill} 因此能连 `npx` 拉起来的那一层一起收掉。
 * 这里会出什么错：日志不重定向，宿主的 stderr 就混进本进程的 stderr，把 ACP 这一侧的话冲散。
 */
async function startHost(
  paths: HostPaths,
  entry: string | undefined,
  range: string | undefined,
  hooks: Pick<EnsureHostOptions, "log" | "onStage" | "signal">,
): Promise<ChildProcess> {
  mkdirSync(paths.logs, { recursive: true });
  const plan = launchPlan(paths, entry, range);
  const output = join(paths.logs, SPAWN_LOG);
  hooks.log?.(`拉起宿主：${plan.command} ${plan.args.join(" ")}（它的输出在「${output}」）`);
  // 日志那一份开、交给子进程、父进程这一侧当场关：中间没有 `await` 是有意的 —— 子进程可能在这一拍
  // 里就退了（假 npx、或 npm 认不得参数），而 `exit` 只发一次：等到 `waitForHostFile` 挂监听时它
  // 已经发过的话，那一句就永远等不到，屏上只会是个不起性的拉起
  const fd = openSync(output, "a");
  const child = spawn(plan.command, plan.args, {
    detached: true,
    stdio: ["ignore", fd, fd],
    // Windows 上 `npx` 是一个 `.cmd` 批处理，不起 shell 就 spawn 不起来。其余平台一律不起 shell：
    // 数据根里带空格时，交给 shell 拆参数只会把它拆坏
    ...(process.platform === "win32" ? { shell: true } : {}),
  });
  // 子进程拿着自己那一份：这边用完就还，不然它一直挂在本进程的句柄表上
  closeSync(fd);
  // `npx` 那一路的下载与安装都在这一个子进程里，分不出边界（见 `HostLaunchStage`）：两档连着报，
  // 后一档的措辞把两步都说进去。盘上那一份（`node <入口>`）这两步一件都不发生，一句都不报
  if (plan.via === "npx") {
    hooks.onStage?.("downloading");
    hooks.onStage?.("installing");
  }
  return child;
}

/**
 * 这一趟起哪一份。
 *
 * `--port 0` 是有意的：端口不是用户在这里做的决定，缺省端口可能已经被同一个用户另一份数据根的宿主
 * 占着；地址本来就从发现文件读，这里不需要事先约定一个数。
 *
 * pin 指的就是本地这一版时起本地这一份、不出网：那是「就地换过」的形状（`npm i -g`、docker、桌面端）
 * 已经升完了，而且宿主一启动就会把这条已经不指向别处的 pin 清掉（`packages/host/src/cli.ts` 的 `serve`：
 * 装 `upgrades` 那一颗、随后 `app.start()`）。
 *
 * 本地这一档跑的是哪一份脚本分三种情形：给了 `entry` 就是它（不再看本进程的 `argv[1]`）；没给就看
 * `argv[1]`（ACP 那一路 —— 它的入口本来就是宿主）；两样都没有就看那一格版本范围（发布安装：宿主
 * 没随包带，只能 `npx`）；三样都给不出，就没有能再跑一遍的东西，这一趟起不来。
 */
function launchPlan(
  paths: HostPaths,
  entry: string | undefined,
  range: string | undefined,
): { command: string; args: readonly string[]; via: "npx" | "local" } {
  const serve = ["serve", "--ai-zen-dir", paths.dataRoot, "--port", "0"];
  const pin = readVersionPin(paths.versionPinFile);
  if (pin !== undefined && pin.version !== hostVersion()) {
    return { command: "npx", args: ["-y", `${HOST_PACKAGE}@${pin.version}`, ...serve], via: "npx" };
  }

  const script = entry ?? process.argv[1];
  if (script !== undefined) {
    return { command: process.execPath, args: [script, ...serve], via: "local" };
  }
  if (range !== undefined && range !== "") {
    return { command: "npx", args: ["-y", `${HOST_PACKAGE}@${range}`, ...serve], via: "npx" };
  }
  throw new Error(
    "起不来宿主：这个进程不是从一个脚本起来的，没有能再跑一遍的东西，也没有给宿主版本范围（range）",
  );
}

/**
 * 「照 pin 换一版再起」这个请求，只在 {@link waitForHostFile} 与 {@link launchOnce} 之间用：
 * 它不是失败，抛出去只为从等待循环里出来，句子不给人看。
 */
class UpgradeRequested extends Error {
  constructor() {
    super("the host exited to be replaced by the version its pin asks for");
  }
}

/**
 * 等发现文件出现，不猜时长：拉起那一刻起盯着 `run/` 这个目录，谁把它写进来就醒。
 * 子进程比文件先走就没有等的必要了 —— 那一台没起来，句子带上它自己的日志在哪。
 */
async function waitForHostFile(
  paths: HostPaths,
  child: ChildProcess,
  stale: number | undefined,
  options: EnsureHostOptions = {},
): Promise<HostFileInfo> {
  const { log, onStage, signal } = options;
  const directory = dirname(paths.hostFile);
  // 目录自己建：要盯着一个位置，那个位置得先在
  mkdirSync(directory, { recursive: true });
  log?.(`等它把「${paths.hostFile}」写出来`);

  const wakeup = createWakeup();
  let stopped: string | undefined;
  let replacing = false;
  let cancelled = false;
  const stop = (reason: string): void => {
    stopped ??= reason;
    wakeup.fire();
  };

  const watcher = watch(directory, () => wakeup.fire());
  watcher.on("error", (cause) => stop(`盯着「${directory}」这个目录失败了：${cause.message}`));
  // 取消从一个信号进来、等在 `wakeup` 上：不 fire 的话这一圈照样挂着，直到它自己写出发现文件
  const onAbort = (): void => {
    cancelled = true;
    wakeup.fire();
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  const onExit = (code: number | null, signal: NodeJS.Signals | null): void => {
    // 那个码是「我按 pin 换一版退的」，不是「我拉不起来」：把请求往上交，错误句留给真起不来的那些
    if (code === UPGRADE_EXIT_CODE) {
      replacing = true;
      wakeup.fire();
      return;
    }
    stop(`它退了（${signal ?? `退出码 ${String(code)}`}）`);
  };
  child.once("exit", onExit);
  child.once("error", (cause) => stop(`它起不来：${cause.message}`));
  // 挂上监听的那一拍它可能已经退了（`exit` 只发一次）：这个读数是唯一看得出来的一处
  if (child.exitCode !== null || child.signalCode !== null) onExit(child.exitCode, child.signalCode);

  try {
    for (;;) {
      if (cancelled) throw cancelledError(paths);
      const found = readHostFile(paths.hostFile);
      if (found !== undefined && found.pid !== stale) {
        // 发现文件写出来了 = 宿主进程真的在跑，剩下的是连上（那一档由调用方报）
        onStage?.("starting");
        return found;
      }
      if (replacing) throw new UpgradeRequested();
      if (stopped !== undefined) {
        throw new Error(
          `起不来宿主：数据根「${paths.dataRoot}」上那一份在写出「${paths.hostFile}」之前${stopped}；` +
            `它的输出在「${join(paths.logs, SPAWN_LOG)}」`,
        );
      }
      await wakeup.next();
    }
  } finally {
    signal?.removeEventListener("abort", onAbort);
    watcher.close();
  }
}

/**
 * 这一趟已经被取消了：起子进程之前判一次（那时还没有东西可收）。
 *
 * 句子与 {@link cancelledError} 同一句：取消不是「宿主起不来」，两者在屏上的下一句话不一样。
 */
function throwIfAborted(signal: AbortSignal | undefined, paths: HostPaths): void {
  if (signal?.aborted === true) throw cancelledError(paths);
}

/** 取消那一句：说清这一次拉起被中止、宿主没起 */
function cancelledError(paths: HostPaths): Error {
  return new Error(`已取消拉起宿主：数据根「${paths.dataRoot}」上的这一趟中止了，宿主没有起来`);
}

/**
 * 收掉拉不起来的那一个。
 *
 * POSIX 上先杀整个进程组（`detached` 让子进程自成一组）：只杀 `npx` 的话，它已经交出去的那个宿主会变成
 * 孤儿，下一次拉起就成了「两台抢一个数据根」。Windows 上没有进程组可杀，只能杀自己这一层。
 */
function kill(child: ChildProcess): void {
  const pid = child.pid;
  if (pid === undefined) return;
  if (process.platform !== "win32") {
    try {
      process.kill(-pid, "SIGTERM");
      return;
    } catch {
      // 组已经不在了（它早退干净）：落到下面那一下
    }
  }
  try {
    child.kill("SIGTERM");
  } catch {
    // 已经退了
  }
}

/**
 * 叫醒等的那个人。`fire` 先到也算数：下一圈 `next` 当场就醒 ——
 * 检查与挂上等待之间发生的那一件事因此不会漏掉。
 */
function createWakeup(): { next(): Promise<void>; fire(): void } {
  let waiting: (() => void) | undefined;
  let fired = false;
  return {
    next(): Promise<void> {
      if (fired) {
        fired = false;
        return Promise.resolve();
      }
      return new Promise<void>((resolve) => {
        waiting = resolve;
      });
    },
    fire(): void {
      const once = waiting;
      waiting = undefined;
      if (once === undefined) fired = true;
      else once();
    },
  };
}
