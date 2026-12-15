/**
 * `linkHost` 的进出口：日志交给调用方（不写 stderr）、判死与接回各自交得出去、「此刻连着哪一台」随时问得
 * 出来、调用方给的那一格钟真的落在连接上。五件事各一条用例，跑的都是真宿主（`packages/host/dist/cli.js`，
 * `pnpm -r build` 之后才有）。
 *
 * - **成对**：杀一台 → `onGone` 一次；接回来 → `onReconnected` 一次，无论接回来的是新地址（重新发现换上
 *   了一台，第一条）还是同一个地址（旧端口上又起了一台，第二条）。两条都要 `info` 的五格与盘上那份相同；
 * - **接不回**：重新发现既找不到也拉不起来时，那一支只有一行日志，`onReconnected` 不叫，`current()` 是
 *   `undefined`（第三条）；
 * - **前缀**：这一层写的行不带 `acp: `，ACP 那一侧自己补上（第四条，`acpLog` 拿一个假去处验）；
 * - **钟**：注入那一格只在断线那一刻被读，重新发现换上的那一条也是同一格（第五条的判据，见那一处注释）。
 *
 * 判死上界一律注入一个短值（`goneAfterMs`）：判据仍然是「断满这么久就算没了」，只是这个「这么久」由用例
 * 给 —— 真等满五秒既慢又验不出别的东西。
 *
 * 第二个地址那一台是 `ensureHost` 按 `argv[1]` 拉起来的（`linkHost` 不传 `entry`），所以这一份把本进程的
 * `argv[1]` 临时摆成宿主入口 —— 那正是 ACP 那一路的形状，跑完还原。
 */
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { acpLog } from "../acp/acp.js";
import { pathsFor, type HostPaths } from "../host/paths.js";
import { isProcessAlive, readHostFile, type HostFileInfo } from "../server/HostFile.js";
import { ensureHost } from "./ensureHost.js";
import { HostGoneError } from "./failures.js";
import { linkHost, type HostLink } from "./hostLink.js";
import { bedClock, until } from "../../test/bed.js";

/** 真宿主那一份入口（`packages/host/package.json` 的 `exports["."]` 指的也是它） */
const HOST_ENTRY = fileURLToPath(new URL("../../../host/dist/cli.js", import.meta.url));

/**
 * 换地址那条用例的判死上界：够短，于是不必真等五秒。
 *
 * 不能短到「链接还没认清断了多久就判死」的程度（那时宿主可能只是换了个 socket），也长不过一次真实的
 * 判死窗口 —— 三百毫秒里那几件事（FIN 到达、上界定满）各自都留了余量。
 */
const SHORT_GONE_AFTER_MS = 300;

/**
 * 同一地址那条用例的判死上界，与上一条不同：它要**排在**「新那台已经能连上」之前，又得**晚于**那台把发现
 * 文件写出来（否则 `ensureHost` 会另拉一台，地址就换了，验的成了上一条）。
 *
 * 这三个时刻都是量出来的，不是猜的（这一台机器上）：宿主从 `spawn` 到写出发现文件约 230ms；客户端那条
 * socket 断开之后的重连间隔是 0 / 250 / 750 / 1750… ms。用例的排法是「杀 → 等 300ms（让第二次重连落空，
 * 于是新那台不可能在判死之前接上）→ 在旧端口起一台（约 230ms 后写出文件）」，于是：
 *
 * - 判死必须晚于新那台的发现文件（+300+230 ≈ 530ms），这一段是 `ensureHost` 找得到它的窗口；
 * - 判死必须早于第三次重连（750ms），否则那一条自己接上了，一次判死都不会发生。
 *
 * 620ms 落在这两者中间（前后各一百多毫秒）。判死在 750 之前发生，于是这一段走的必然是「重新发现读到了
 * 盘上的新那一台、连上它」；而「旧 socket 在重新发现途中自己接上了」那一支（`redial` 里 `!from.gone`）
 * 是一个更窄的窗口，见 `hostLink.ts` 那一处的注释，这一条用例不去抢它。
 */
const SAME_ADDRESS_GONE_AFTER_MS = 620;

/**
 * 在旧端口上再起一台之前先等这么久：让断开之后的第二次重连（+250ms）先落空。
 *
 * 不等的话，新那台可能在那一次重连之前就 listening，于是那一条 socket 自己接上了，一次判死都不会发生 ——
 * 这一条用例要的是「判死之后重新发现捡起同一地址上的新那一台」，那两件事得有先后。
 */
const REVIVE_AFTER_MS = 300;

/** 这一份用例起过的每一台与每一条链接：`afterEach` 逐个收掉 */
const opened: {
  readonly dir: string;
  readonly paths: HostPaths;
  links: HostLink[];
  pids: number[];
}[] = [];

afterEach(async () => {
  for (const one of opened.splice(0)) {
    for (const link of one.links) await link.close();
    for (const pid of one.pids) await stopHost(pid);
    // `linkHost` 自己拉起的那一台不在上面那份名单里（它只把链接交出来）：按数据根收一遍
    await stopStrays(one.dir);
    await rm(one.dir, { recursive: true, force: true });
  }
});

/** 一个临时数据根，记账用 */
async function scaffold(): Promise<{
  dir: string;
  paths: HostPaths;
  one: { dir: string; paths: HostPaths; links: HostLink[]; pids: number[] };
}> {
  const dir = await mkdtemp(join(tmpdir(), "agents-host-link-"));
  const paths = pathsFor(dir);
  const one = { dir, paths, links: [] as HostLink[], pids: [] as number[] };
  opened.push(one);
  return { dir, paths, one };
}

/** 轮询到 `probe` 交出一个真值；到上界就抛，绝不空等一个固定时长。钟是台面那一格（`bed.ts`） */
async function waitFor<T>(
  probe: () => T | undefined,
  what: string,
  timeoutMs: number,
): Promise<NonNullable<T>> {
  const deadline = bedClock.now() + timeoutMs;
  for (;;) {
    const value = probe();
    if (value !== undefined && value !== null) return value;
    if (bedClock.now() >= deadline) {
      throw new Error(`等「${what}」超时（${String(timeoutMs)}ms）`);
    }
    await bedClock.wait(50);
  }
}

/** 收掉一台宿主：先 SIGTERM（它自己会关库、清发现文件），轮询到进程真的没了；十秒还不走就 SIGKILL 再等 */
async function stopHost(pid: number): Promise<void> {
  if (!isProcessAlive(pid)) return;
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    return;
  }
  try {
    await waitFor(
      () => (!isProcessAlive(pid) ? true : undefined),
      `宿主 ${String(pid)} 收尾退出`,
      10_000,
    );
  } catch {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // 就在这一下之前退了
    }
    await waitFor(
      () => (!isProcessAlive(pid) ? true : undefined),
      `宿主 ${String(pid)} 被 SIGKILL 收掉`,
      10_000,
    );
  }
}

/**
 * 把这个数据根上还活着的宿主全收掉。
 *
 * 名单上那几台是这一份用例自己起的（第一台、同一端口上再起的那一台）；`linkHost` 重新发现时拉起的那一台
 * 只有数据根这一个线索 —— 它的命令行里带着 `--ai-zen-dir <数据根>`，而那个目录是这条路独一份的。
 * 一条都不剩才算收干净：留着的那一台会一直听着端口、占着库。
 */
async function stopStrays(dir: string): Promise<void> {
  let listed: string;
  try {
    listed = execFileSync("pgrep", ["-f", "--", `--ai-zen-dir ${dir}`], { encoding: "utf8" });
  } catch {
    // 一个都没有时 `pgrep` 以 1 退出，不是失败
    return;
  }
  const pids = listed
    .split("\n")
    .map((line) => Number(line.trim()))
    .filter((pid) => Number.isInteger(pid) && pid > 0);
  for (const pid of pids) await stopHost(pid);
}

/**
 * 在给定的端口上起一台真宿主，指着同一份数据根（`--port <旧端口>`）。
 *
 * 不等它写出发现文件：那条用例要的是「它起来的那一下与判死那一下撞在一起」，等着就把那一段等待挪到了
 * 判死之前（于是判死永远落在它写完文件之后，验的成了另一条路）。收尾由 `afterEach` 按 pid 收。
 */
function startOn(paths: HostPaths, port: number): ChildProcess {
  const child = spawn(
    process.execPath,
    [HOST_ENTRY, "serve", "--ai-zen-dir", paths.dataRoot, "--port", String(port)],
    // 它的输出没人看：这一条只看发现文件与那条链接上的事
    { stdio: "ignore" },
  );
  // 不把这一份用例的事件循环挂在一个子进程上（它由 `afterEach` 负责收掉）
  child.unref();
  return child;
}

/** 把本进程的 `argv[1]` 临时摆成给定的值（`undefined` = 那条路平时拿不到的东西），跑完还原 */
async function withArgv1<T>(value: string | undefined, run: () => Promise<T>): Promise<T> {
  const original = process.argv[1];
  const argv = process.argv as unknown as (string | undefined)[];
  argv[1] = value;
  try {
    return await run();
  } finally {
    argv[1] = original;
  }
}

describe("linkHost：判死、接回来、此刻那一台", () => {
  it("宿主被杀、换上了另一台：onGone 与 onReconnected 各一次，current() 跟着换地址", async () => {
    const { dir, paths, one } = await scaffold();

    // 第一台自己起：`linkHost` 找不到活着的宿主时会自己拉，但那时它要的是 `argv[1]` ——
    // 这一台先摆在盘上，用例于是从「连着一台」开始
    const first = await ensureHost(paths, { entry: HOST_ENTRY });
    one.pids.push(first.info.pid);

    await withArgv1(HOST_ENTRY, async () => {
      const lines: string[] = [];
      const gone: HostGoneError[] = [];
      const swapped: HostFileInfo[] = [];
      // 给了 `log` 于是每一句都落在 `lines` 里（默认一句都不写，一条也不许写到 stderr）
      const link = await linkHost(paths, {
        log: (line) => lines.push(line),
        goneAfterMs: SHORT_GONE_AFTER_MS,
      });
      one.links.push(link);
      link.onGone((cause) => gone.push(cause));
      link.onReconnected((info) => swapped.push(info));

      // 起手：连上那一下也走 log，而「此刻连着哪一台」问得出来（五格与盘上那份逐格相同）
      expect(lines.some((line) => line.startsWith("connected to "))).toBe(true);
      expect(link.current()).toEqual(readHostFile(paths.hostFile));

      // 杀得干脆一点：SIGKILL 让这一条 socket 当场断，判死按断线时长算（注入的那个上界）
      process.kill(first.info.pid, "SIGKILL");
      const cause = await waitFor(() => gone.at(0), "判死那一下", 20_000);

      // 判死：叫一次、说的是那一条地址与那个上界，log 里那一句也在
      expect(gone).toHaveLength(1);
      expect(cause.url).toBe(first.info.url);
      expect(cause.waitedMs).toBe(SHORT_GONE_AFTER_MS);
      expect(lines.some((line) => line.includes("is gone") && line.includes(first.info.url))).toBe(
        true,
      );

      // 接回来：`linkHost` 重读发现文件、按 `argv[1]`（宿主入口）再拉起一台，连上新地址
      const next = await waitFor(() => swapped.at(0), "接回来那一台", 30_000);
      expect(swapped).toHaveLength(1);

      // 换地址那一支：pid 与地址都换了，五格与盘上那份相同
      expect(next.pid).not.toBe(first.info.pid);
      expect(next.url).not.toBe(first.info.url);
      expect(next.dataRoot).toBe(dir);
      expect(readHostFile(paths.hostFile)).toEqual(next);
      expect(isProcessAlive(next.pid)).toBe(true);
      expect(link.version()).toBe(next.version);
      // log 里那两句都在：拉起那一句是 `ensureHost` 交进来的，接回那一句是 `redial` 自己写的
      expect(lines.some((line) => line.startsWith("拉起宿主："))).toBe(true);
      expect(lines.some((line) => line.includes(`reconnected to ${next.url}`))).toBe(true);

      // 「此刻」跟着换：换过地址之后问到的就是新那一条
      expect(link.current()).toEqual(next);
      expect(link.current()?.url).toBe(next.url);

      // 接回来的那一条真的能用：握手那一条 query 落在新宿主上
      await expect(link.query("host.initialize", undefined)).resolves.toHaveProperty(
        "protocolVersion",
        1,
      );
    });
  }, 60_000);

  it("同一个端口又起来一台：成对的另一支，接回来的仍是旧地址那一份", async () => {
    const { dir, paths, one } = await scaffold();
    const first = await ensureHost(paths, { entry: HOST_ENTRY });
    one.pids.push(first.info.pid);
    const port = Number(new URL(first.info.url).port);

    await withArgv1(HOST_ENTRY, async () => {
      const lines: string[] = [];
      const gone: HostGoneError[] = [];
      const swapped: HostFileInfo[] = [];
      const link = await linkHost(paths, {
        log: (line) => lines.push(line),
        goneAfterMs: SAME_ADDRESS_GONE_AFTER_MS,
      });
      one.links.push(link);
      link.onGone((cause) => gone.push(cause));
      link.onReconnected((info) => swapped.push(info));
      expect(link.current()).toEqual(readHostFile(paths.hostFile));

      // 杀掉；等第二次重连落空之后，在同一份数据根、同一个端口上再起一台 —— 旧地址于是又有人听了，
      // 而那是另一个进程（见 {@link REVIVE_AFTER_MS} 与 {@link SAME_ADDRESS_GONE_AFTER_MS} 的排法）
      process.kill(first.info.pid, "SIGKILL");
      await new Promise((resolve) => setTimeout(resolve, REVIVE_AFTER_MS));
      const revived = startOn(paths, port);
      const revivedPid = await waitFor(() => revived.pid, "那一台真起来（交回 pid）", 10_000);
      const revivedInfo = await waitFor(
        () => {
          const found = readHostFile(paths.hostFile);
          return found?.pid === revivedPid ? found : undefined;
        },
        "旧端口上那一台写出发现文件",
        20_000,
      );
      one.pids.push(revivedInfo.pid);

      // 判死照旧：一次、说的是旧地址与那个上界
      const cause = await waitFor(() => gone.at(0), "判死那一下", 20_000);
      expect(gone).toHaveLength(1);
      expect(cause.url).toBe(first.info.url);
      expect(cause.waitedMs).toBe(SAME_ADDRESS_GONE_AFTER_MS);

      // 接回来：成对的那一次照叫，交出的还是旧地址 —— 端口没变，进程换了
      const back = await waitFor(() => swapped.at(0), "接回来那一台", 30_000);
      expect(swapped).toHaveLength(1);
      expect(back.url).toBe(first.info.url);
      expect(back.pid).toBe(revivedInfo.pid);
      expect(back.pid).not.toBe(first.info.pid);
      // 五格与盘上那份相同，那一台真的活着
      expect(readHostFile(paths.hostFile)).toEqual(back);
      expect(isProcessAlive(back.pid)).toBe(true);
      expect(link.version()).toBe(back.version);

      // 那条链接落在旧地址上，且是活的：握手那一条 query 由它答
      expect(link.current()).toEqual(back);
      await expect(link.query("host.initialize", undefined)).resolves.toHaveProperty(
        "protocolVersion",
        1,
      );
    });
  }, 60_000);

  it("接不回：只有一行日志，不叫 onReconnected，current() 是 undefined", async () => {
    const { paths, one } = await scaffold();
    const first = await ensureHost(paths, { entry: HOST_ENTRY });
    one.pids.push(first.info.pid);

    const lines: string[] = [];
    const gone: HostGoneError[] = [];
    const swapped: HostFileInfo[] = [];
    const link = await linkHost(paths, {
      log: (line) => lines.push(line),
      goneAfterMs: SHORT_GONE_AFTER_MS,
    });
    one.links.push(link);
    link.onGone((cause) => gone.push(cause));
    link.onReconnected((info) => swapped.push(info));
    // 起手问得出来：此刻是那一台
    expect(link.current()?.url).toBe(first.info.url);

    // 重新发现没有能再跑一遍的东西（`argv[1]` 摆成空）：于是这一支落在「找不到也拉不起来」上
    await withArgv1(undefined, async () => {
      process.kill(first.info.pid, "SIGKILL");
      const cause = await waitFor(() => gone.at(0), "判死那一下", 20_000);
      expect(cause.waitedMs).toBe(SHORT_GONE_AFTER_MS);

      // 接不回：只有那一行日志，接回一格不叫（那一行写出来的时候这一次重新发现已经收场了）
      const line = await waitFor(
        () => lines.find((one) => one.startsWith("cannot find or start a host under ")),
        "接不回那一行",
        20_000,
      );
      expect(line).toContain(paths.dataRoot);
      expect(line).toContain(first.info.url);
      expect(swapped).toHaveLength(0);

      // 此刻不知道谁在服务：那一台已经判死，重新发现也没接回来
      expect(link.current()).toBeUndefined();
      // 调用当场失败，不排在一条已经死掉的连接上等一个不会来的答复
      await expect(link.query("host.initialize", undefined)).rejects.toBeInstanceOf(HostGoneError);
      expect(gone).toHaveLength(1);
    });
  }, 60_000);

  it("日志：这一层写的行不带 acp: 前缀，ACP 那一侧自己补上", async () => {
    const { paths, one } = await scaffold();
    const first = await ensureHost(paths, { entry: HOST_ENTRY });
    one.pids.push(first.info.pid);

    const lines: string[] = [];
    const link = await linkHost(paths, { log: (line) => lines.push(line) });
    one.links.push(link);
    // 起手那一句是真事件写出来的：地址、pid、版本、数据根都在，前缀不在
    const connected = lines.find((line) => line.startsWith("connected to "));
    expect(connected).toContain(first.info.url);
    expect(lines.every((line) => !line.startsWith("acp: "))).toBe(true);

    // ACP 那一侧交给它的去处补前缀：同一批句子逐行变成 `acp: <原句>`，正文一字不改
    const toAcp: string[] = [];
    const sink = acpLog((line) => toAcp.push(line));
    for (const line of lines) sink(line);
    expect(toAcp).toEqual(lines.map((line) => `acp: ${line}`));
  }, 30_000);

  /**
   * 钟那一格（`HostLinkOptions.now`）的判据不能只看类型：`linkHost` 交回的链接上没有 `lostAt`，所以
   * 「注没注进去」只能从那一格钟自己被没被读到上看。那一层读钟只有一处 —— 断线那一刻写 `lostAt`
   * （`hostClient.ts` 的 `unlinked`）：于是连在手上的那一段时间里它一次都不该被叫，断的那一刻才叫，
   * 叫了就是它走到连接那一层了。
   */
  it("注入的那一格钟一路走到每一条连接上：连着时一次都不读，断的那一刻读，换上的那一条也读", async () => {
    const { paths, one } = await scaffold();
    const first = await ensureHost(paths, { entry: HOST_ENTRY });
    one.pids.push(first.info.pid);

    /**
     * 交给这一层的是**一格数得清次数的钟**：`HostLink` 上没有被写下那个数的一格可读（`lostAt` 在
     * `HostConnection` 上，这条链接不把它转出来），所以这一条能验的只是「它被读到了」—— 读到什么值
     * 从这里看不见，也不影响任何一格。
     */
    let reads = 0;
    const link = await linkHost(paths, {
      goneAfterMs: SHORT_GONE_AFTER_MS,
      now: () => {
        reads += 1;
        return Date.now();
      },
    });
    one.links.push(link);
    expect(reads).toBe(0);

    const swapped: HostFileInfo[] = [];
    link.onReconnected((info) => swapped.push(info));

    // `argv[1]` 摆成宿主入口：这一次判死引出的重新发现会真的再拉起一台、再连一条 —— 要验的正是
    // 「换上的那一条带的也是同一格钟」，所以那一条也得走一遍
    await withArgv1(HOST_ENTRY, async () => {
      process.kill(first.info.pid, "SIGKILL");
      await until(() => reads > 0, "连接断的那一刻读一次注入的钟", 20_000);

      const next = await waitFor(() => swapped.at(0), "接回来那一台", 30_000);
      one.pids.push(next.pid);
      process.kill(next.pid, "SIGKILL");
      await until(() => reads > 1, "换上的那一条断的那一刻又读了一次", 20_000);
    });
    expect(reads).toBe(2);
  }, 60_000);
});
