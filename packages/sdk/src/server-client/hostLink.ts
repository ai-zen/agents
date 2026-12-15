/**
 * 这一条 ACP 连接手里「对宿主的那一条」，换成会重新发现的那一条。
 *
 * 今天之前 `acp.ts` 的一生是「启动时 `ensureHost` 一次 → `connectHost` 一条走到尾」：判死之后
 * `hostClient.ts` 只按**同一个 url** 重连，宿主换了端口再起、或者根本没起，这条连接就永远回不来。
 * 对端在那之后能从这一层拿到的只有每一条流收场时的那一片 `state_update: "unknown"`（`agent.ts`
 * 的 `streamEnded`：一条流收场发一片，同一段挂了两次收场就两片；`alive` 为假的那一条不补片 ——
 * 那一次 `session/new` / `session/resume` 本身已经以失败告终；`stop()` 走的那次收场也不补片，
 * 那是 `session/close` 自己刚说完的事）。旧版客户端不是这个形状：它的调用方每次
 * 重连都重走一遍「读发现文件 → 探活 → 不在就拉起一台 → 连上」（`reference/agents/packages/client/
 * src/connection.ts:355` 的 `ensureHost`、`:451` 的 `launchOnce`，`reconnectUntilConnected`
 * （`packages/client/src/reconnect.ts:75`）只是「再试一次」的外壳）。这里把那一圈搬回这一层：
 *
 * - 判死那一下（`HostConnection.onGone`）重读 `<数据根>/v2/run/host.json`、探活 —— `ensureHost` 本来
 *   就是这个形状（活着就连它、不在就按升级 pin 选版本拉起一台、认得 75 那一路），直接用它；
 * - 连上之后把手里那一条换掉：`AcpAgent` 那边看到的是一份不变的链接，下一次 `session/resume`
 *   落在新地址上，不是旧 url；
 * - 已经挂过的会话不自动重挂（上一件的判词，`agent.ts` 的 `streamEnded` 那一处写着为什么），
 *   重挂留给对端下一次 `session/new` / `session/resume`。
 *
 * 拉起要有节制：**同一次判死只重新发现一次**，这一次失败就退回手上那一条按同一个 url 重连，
 * 不再自己重试。两次重新发现之间至少要「接上 → 再断 → 断满 `HOST_GONE_AFTER_MS`」这三步，所以
 * 隔得开。判死期间这个进程每秒做的只有 tRPC 那一条重连（`hostClient.ts` 的 `reconnectDelay`
 * 封顶 1 秒：一条对着死端口的空 socket，当场 ECONNREFUSED），加每 5 秒一次 `PING`。
 *
 * 进出都要能给外面看见，三件事都在这一层：**判死**（`onGone`）、**接回来了哪一台**（`onReconnected`）、
 * 以及**此刻连的是哪一台**（`current()`）。第一个原来只有 `connectHost` 那一层有，界面手上的这一条链接
 * 没有往外说 —— 于是一段会话都没挂的连接上「宿主没了」全靠某条流以 `lost` 收场去猜，而没有流的时候那个
 * 信号根本不出现；第二个只有这一层知道（换 url 是这里做的），界面要更新「连的是哪一台」只能从这里拿；
 * 第三个是「此刻」那一问：前两格说的是**变化**，界面渲染那一行要的是**现在**。日志同理：那几句原来写死
 * stderr，TUI 一起来就冲屏，现在交给调用方（{@link HostLinkOptions.log}），前缀也由调用方定。
 *
 * 这一条链接的令牌在这一层交：它手上就是数据根（`paths`），而本机那一串就在同一个数据根里
 * （`v2/run/token`）。ACP 那个进程走的就是这一条 —— 拉到宿主之后从同一个数据根读走那一串交上去，
 * 自己不造、也不把它写进 stdout（`TRD.md` §17.1：stdout 上只有 ACP 帧）。
 */
import type { HostPaths } from "../host/index.js";
import { localToken } from "../credential/local.js";
import { readHostFile, type HostFileInfo } from "../server/HostFile.js";
import { ensureHost } from "./ensureHost.js";
import {
  connectHost,
  type HostConnection,
  type HostGoneError,
  type HostStream,
  type HostStreamEnd,
} from "./hostClient.js";

/** 一次连上：那一条连接，以及连的是谁（发现文件上那几格，日志与版本号从这里来） */
interface Dialed {
  readonly connection: HostConnection;
  readonly info: HostFileInfo;
}

/**
 * 会换 url 的那一条：形状与 `HostConnection` 差两处，都是为了「换过一台之后」。
 *
 * - `subscribe` 是异步的：判死之后正在重新发现时，挂一条流要等到「落在哪一条连接上」定下来 ——
 *   同步返回就没法表达「等一等」，只得先交一条还不知道挂在哪儿的流出去；
 * - 版本号是问出来的：换上的那一台可能不是同一个版本（升级 pin 那一路），`initialize` 答的那三格
 *   要跟着走。
 */
export interface HostLink {
  query(path: string, input: unknown): Promise<unknown>;
  mutate(path: string, input: unknown): Promise<unknown>;
  subscribe(
    path: string,
    input: unknown,
    onFrame: (frame: unknown) => void,
    onEnd: (end: HostStreamEnd) => void,
  ): Promise<HostStream>;
  /** 此刻连的那一台自报的版本号（发现文件上那一格） */
  version(): string;
  /**
   * 此刻连着的那一台是谁：发现文件那五格，**现读**，不是缓存。
   *
   * 为什么是这一格、而不是「一份订阅 + 缓存一份」：界面在渲染那一帧要的是**此刻**（「连着 `ws://…`、
   * pid、版本」那一行），而 `onReconnected` 只在换手那一下叫 —— 缓存就得由它和这一层一起维护，
   * 中间任何一次没对上，那一行说的就是上一台。发现文件本来就是一个文件读（几格 JSON），渲染那一刻
   * 读一遍的成本可以忽略，换来的是这一问没有过期的时候。
   *
   * `undefined` 的意思是「**此刻不知道谁在服务**」，两处会给它：这条链已经关了；手上这一条已经判死、
   * 重新发现还没把它接回来 —— 那个窗口里盘上那份可能已经写着另一台，照它答就等于说「连着 X」而其实
   * 没连着。
   *
   * 其余情形都答得出：盘上那份说的正是我们连着的这个地址就用它（pid、版本、起来那一刻都是最新的）；
   * 说的是别的地址（同一个数据根上又起了一台、而我们还停在旧那一条上）就用手上这一份的记录 ——
   * 那个地址才是「谁在服务我」的答案，见 {@link recordedAt}。
   *
   * 盘上那份**读不动**就照着抛（`readHostFile` 只把「文件不在」折成 `undefined`）：那是这台机器上的
   * 一个真错误，不该在「谁在服务」这一问上被说成「没有谁在服务」。
   */
  current(): HostFileInfo | undefined;
  /**
   * 判死那一下叫一次，每一扇断线窗口各一次 —— 形状与语义照 `connectHost` 的同名一格
   * （`HostGoneError` 说的是「哪一条地址、断了多久才算没了」），只是这里已经换过几台也可能。
   *
   * **判死与接回是成对的**：一次判死对应一次 {@link onReconnected}，无论接回来的是同一个地址
   * （旧那台自己回来了）还是新地址（重新发现换上了一台）。界面因此只靠这两格就能做「断了 / 接上了」
   * 那一段提示，不必从某条流的收场上去猜。
   *
   * 单独交出来是因为「判死」不能只从流上去猜：一段会话都没挂过的连接（编辑器刚连上、还没建会话）
   * 上一条流都没有，界面上那颗灯于是不会动。返回摘掉这一条监听。
   */
  onGone(listener: (cause: HostGoneError) => void): () => void;
  /**
   * 接回来之后叫一次：参数是接回来的那一份发现文件（地址、pid、版本、数据根、起来那一刻）。
   * 界面靠它更新「连的是哪一台」—— 换 url 是这一层做的，别处看不到新的那一个。
   *
   * 「接回来」不只是「换了地址」：重新发现这一趟里旧地址上那一台自己回来了，也算接回来了，也叫这一次
   * （见 `redial` 里那一支）。少了那一支，界面收到过 `onGone` 却永远收不到接回，「连接断了」那句提示
   * 就一直挂着，直到下一次真正换地址。
   *
   * **接不回**（重新发现找不到、也拉不起来）是另一个出口，今天**没有**：那一支只写一行日志，手上那一条
   * 继续按同一个 url 重连（`redial` 的 catch），`onGone` 之后就停在那里。所以「成对」有一个前提：
   * 接回真的发生了。要区分「断了还在等」与「断了不会再回来」，得再加一格（`onUnreachable` 那一路），
   * 这一版不做。
   *
   * 第一次连上不叫：那一次发生在 {@link linkHost} 返回之前，还挂不上监听；要那一台读 {@link current}。
   * 返回摘掉这一条监听。
   */
  onReconnected(listener: (info: HostFileInfo) => void): () => void;
  close(): Promise<void>;
}

export interface HostLinkOptions {
  /**
   * 一行一条的去处：判死、重新发现、接回来这几处各说一句（拉起宿主那几句从 `ensureHost` 来）。
   *
   * 默认一句都不落：这一层现在也跑在 TUI 底下，往 stderr 直接写会把界面冲花。ACP 那一侧的调用点
   * 显式给一个去处 —— 它那一条 stderr 本来就是给人看日志的。
   *
   * 句子里**不带** `acp: ` 这个前缀：前缀是「谁在写日志」的口径，由给这一格的那一方决定
   * （ACP 那一侧自己补上，见 `acp/acp.ts`）。写死在这里的话，`ai` 那个命令行用这条链接时也会
   * 在每一行前面看到一个 `acp:`，而它不是 ACP。
   *
   * 这一格里也有 `ensureHost` 那几句（拉起宿主、等发现文件、按 pin 再拉一次）：它们走的是同一个去处，
   * 于是 ACP 那一侧它们也带 `acp: ` —— 从前那几句是不带的（那时前缀写死在这一层，而 `ensureHost`
   * 拿不到它）。一行日志的前缀不值得为它多开一格去处。
   */
  readonly log?: (line: string) => void;
  /**
   * 断多久算「宿主不在了」：缺省五秒（`hostClient.ts` 的 `HOST_GONE_AFTER_MS`），原样交给这一层连的
   * 每一条连接。判据不变（断满这么久就算没了），换的只是那个界 —— 用例给一个几百毫秒的值，
   * 于是不必为了演一次判死真等五秒。
   */
  readonly goneAfterMs?: number;
  /**
   * 读此刻的钟（毫秒）：原样交给这一层连的**每一条**连接（`hostClient.ts` 的那一格 `now`），重新发现之后
   * 换上的那一条也是同一格。
   *
   * 不给就是 `connectHost` 自己的缺省（`Date.now`）—— 那一层写着为什么它是**默认实现**而不是兜底。
   * 这一层自己一次都不读它：判死按「断满多久」算，不按钟面上的时刻，所以钟走得快慢改不了判死的判据。
   * 它在整条路上只有一个去处：`HostConnection.lostAt`（连接断开那一刻写下的那个数）—— 于是注入一格
   * 固定的钟，那一个数就是给它的那个数，不必与真时间赛跑。
   */
  readonly now?: () => number;
}

/**
 * 起手连一台，之后换 url 换到这条连接收场为止。
 * 第一次连不上就上抛（与今天 `acp.ts` 的行为一致：宿主不在、也拉不起来，这个进程没有活干）。
 */
export async function linkHost(paths: HostPaths, options?: HostLinkOptions): Promise<HostLink> {
  /** 去处：不写就是一句都不落（{@link HostLinkOptions.log}）。`ensureHost` 那几句也走这里 */
  const log = options?.log ?? ((): void => {});
  /** 断多久算判死：调用方给的，或者 `connectHost` 自己的缺省（{@link HostLinkOptions.goneAfterMs}） */
  const goneAfterMs = options?.goneAfterMs;
  /** 那一格钟：调用方给的，或者一条都不给（由 `connectHost` 取它自己的缺省） */
  const now = options?.now;
  const first = await dialOnce(paths, log, goneAfterMs, now);
  let current = first.connection;
  let info = first.info;
  /** 正在跑的那一次重新发现：同一时刻只有一次 */
  let redialing: Promise<void> | undefined;
  let closed = false;
  /** 判死那一下要叫的人 */
  const goneOnlookers = new Set<(cause: HostGoneError) => void>();
  /** 换上一台之后要叫的人 */
  const swapped = new Set<(info: HostFileInfo) => void>();

  /**
   * 这一条连接判死时重新发现。闭包里认的是「我这一条还是不是手上那一条」：换上去之后旧那一条
   * 再叫不算数（它已经收掉了，判死也就不再有意义）。
   */
  const watch = (connection: HostConnection): (() => void) =>
    connection.onGone((cause: HostGoneError) => {
      if (closed || connection !== current) return;
      log(`host at ${info.url} is gone (${cause.message}), re-reading ${paths.hostFile}`);
      // 往外说排在重新发现之前：界面先要知道「看不到了」，再知道「换上了哪一台」——
      // 反过来，那一段里界面会以为手上这一台还好好连着
      for (const listener of [...goneOnlookers]) listener(cause);
      startRedial();
    });
  let unwatch = watch(current);

  /**
   * 这一次判死引出的重新发现：在跑就不叠加。失败也不在这里重试 —— 「一次判死一次重新发现」是节制
   * 的全部内容，重试会把「拉不起来」变成一条忙碌的环（`dialOnce` 里那一趟可能要起子进程、等文件）。
   */
  function startRedial(): void {
    if (redialing !== undefined) return;
    redialing = redial()
      .catch((cause: unknown) => {
        // 重新发现自己出了岔子（读盘、收旧那一条）：记一行，手上那一条照旧按同一个 url 重连
        log(`re-discovering a host under ${paths.dataRoot} failed: ${describe(cause)}`);
      })
      .finally(() => {
        redialing = undefined;
      });
  }

  async function redial(): Promise<void> {
    const from = current;
    const fromUrl = info.url;
    let next: Dialed;
    try {
      next = await dialOnce(paths, log, goneAfterMs, now);
    } catch (cause) {
      // 没有活的、也没有能拉起来的：退回手上那一条。它自己还在按同一个 url 重连，宿主哪天回到
      // 那个地址上就接得上；不在这里重试，见 {@link startRedial}
      log(
        `cannot find or start a host under ${paths.dataRoot}: ${describe(cause)}; ` +
          `kept the connection to ${fromUrl}, which reconnects on its own if a host listens there again`,
      );
      return;
    }
    if (closed) {
      // 这一条 ACP 连接已经收场（stdin 结束）：刚连上的那一条自己收掉，不留一条没人用的 socket
      await next.connection.close();
      return;
    }
    if (!from.gone) {
      // 重新发现这一趟要几百毫秒（拉起一台宿主是其中的大部分），旧地址上那一台可能正好自己回来了：
      // 以它为准，新连的这一条收掉 —— 换过去的话，旧那一条上报过的「这一段还在」的流会跟着旧 socket
      // 一起被无声地收掉
      log(`${fromUrl} came back while re-discovering, staying on it and dropping ${next.info.url}`);
      // 这一支也要往外说「接回来了」：判死与接回**成对**（{@link HostLink.onReconnected}），一次判死
      // 对应一次接回，无论接回的是同一个地址还是新地址。只写日志不给出口的话，界面收到过 `onGone`
      // 却永远收不到接回，「连接断了」那句提示会一直挂着，直到下一次真正换地址
      info = refreshed(paths, fromUrl, info, log);
      for (const listener of [...swapped]) listener(info);
      await next.connection.close();
      return;
    }
    unwatch();
    current = next.connection;
    info = next.info;
    unwatch = watch(current);
    log(
      `reconnected to ${info.url} (host pid ${info.pid}, version ${info.version}); ` +
        `sessions of the old host need a session/resume to attach here`,
    );
    // 换上了：这一格只有这里知道（地址、pid、版本都在这一份发现文件里），交给界面更新「连的是哪一台」。
    // 叫在收掉旧那一条之前：那一下要等 `socket.close()` 回来，界面不该陪它等
    for (const listener of [...swapped]) listener(info);
    // 旧那一条收掉：那个地址上已经没有人，留着只是第二条一直在退避重连的 socket
    await from.close();
  }

  /**
   * 这一次调用该落在哪一条上：判死之后正在重新发现就等它一次 —— 换上了就用新那一条；没换上
   * （重新发现失败）就用回手上那一条，那个时候它的调用当场以 `HostGoneError` 失败，`agent.ts`
   * 按内部错误答对端，对端下一次 `session/resume` 再来。
   */
  async function usable(): Promise<HostConnection> {
    const closedError = (): Error =>
      new Error(`连不到数据根「${paths.dataRoot}」上的宿主：这条链已经关了`);
    if (closed) throw closedError();
    if (redialing !== undefined) await redialing;
    if (closed) throw closedError();
    return current;
  }

  log(
    `connected to ${info.url} (host pid ${info.pid}, version ${info.version}, data root: ${paths.dataRoot})`,
  );

  return {
    async query(path, input) {
      return (await usable()).query(path, input);
    },
    async mutate(path, input) {
      return (await usable()).mutate(path, input);
    },
    async subscribe(path, input, onFrame, onEnd) {
      return (await usable()).subscribe(path, input, onFrame, onEnd);
    },
    version: () => info.version,

    current() {
      if (closed) return undefined;
      // 判死了还没接回来：此刻没有人在为我们服务。盘上那份也许已经写着另一台（重新发现还没接上，
      // 或者有人在别处把地址换了），照它答就等于说「连着 X」而其实没连着
      if (current.gone) return undefined;
      return recordedAt(paths, info.url) ?? info;
    },

    onGone(listener) {
      goneOnlookers.add(listener);
      return () => {
        goneOnlookers.delete(listener);
      };
    },

    onReconnected(listener) {
      swapped.add(listener);
      return () => {
        swapped.delete(listener);
      };
    },

    async close() {
      if (closed) return;
      closed = true;
      unwatch();
      // 关掉之后不再有判死与换上：留着监听只会让界面等一件不会来的事
      goneOnlookers.clear();
      swapped.clear();
      await current.close();
      // 还跑着的那一次重新发现不去等：它连上之后看到 closed 会自己收掉那一条（`redial` 里那一支），
      // 等它就把这一个进程的退出拖到「拉起一台宿主」之后
    },
  };
}

/**
 * 一趟：读发现文件、探活，不在就拉起一台（全是 `ensureHost` 的活），再连上它写下的那个地址 ——
 * 连的时候把这一台本机的令牌一起交上（{@link localTokenOf}）。
 *
 * 连这一下失败就重新发现一次：`ensureHost` 判活与真正连上之间隔着读文件、探端口、建 socket
 * 这几步，那一段里宿主被关掉（或者它写下的那个地址已经没人听了）时，这一趟就落空 —— 而
 * 「这台机器上没有活着的、也拉不起来」才是这个进程该收场的理由。重新发现那一条路（`redial`）
 * 本来就能读一遍新的发现文件，这一趟只是第一次连的时候也走一次。
 *
 * 只走一次，不是重试环：两次都落空就上抛，由 `runAcp` 那一层收场（`startRedial` 那边写着同一
 * 条节制 —— 重试会把「拉不起来」变成一条忙碌的环）。
 *
 * `unref` 那一行两处都要：第一台与重新发现拉起来的那一台都留着服务别人，本进程退出时它们不跟着
 * 走；连不上也照样放开 —— 不放开的话，这个 `ChildProcess` 句柄会替一台不归本进程管着的宿主把
 * 事件循环撑着，ACP 那一侧 stdin 结束之后就走不掉了。
 */
async function dialOnce(
  paths: HostPaths,
  log: (line: string) => void,
  goneAfterMs: number | undefined,
  now: (() => number) | undefined,
): Promise<Dialed> {
  const at = await ensureHost(paths, { log });
  try {
    const token = localTokenOf(paths);
    try {
      return {
        connection: await connectHost(at.info.url, { goneAfterMs, now, token }),
        info: at.info,
      };
    } catch (cause) {
      log(
        `${at.info.url} did not take a connection (${describe(cause)}), re-reading ${paths.hostFile}`,
      );
    }
  } finally {
    at.spawned?.unref();
  }

  const again = await ensureHost(paths, { log });
  try {
    const token = localTokenOf(paths);
    return {
      connection: await connectHost(again.info.url, { goneAfterMs, now, token }),
      info: again.info,
    };
  } finally {
    again.spawned?.unref();
  }
}

/**
 * 这一台本机的令牌：`<数据根>/v2/run/token` 里那一串明文。ACP 那一侧就是这样交令牌的 —— 它拉的
 * 那一台宿主在起来那一趟里把这一串写进 `run/`（`packages/host/src/cli.ts` 的 `ensureLocalToken`），
 * 同一个数据根上它读得到，不必有人手抄。
 *
 * 读在 `ensureHost` **之后**：宿主是被这一趟拉起来的话，文件是它写出来的，在那之前读只会读到空。
 * 读出来是空（文件不在、或者被清空了）就当场抛：拿空串去连只会换来宿主一句「令牌无效」，而事实是
 * 这台机器的数据根上还没有谁交付过一串 —— 两件事的处置不同，一句英文的错误比一个误导的答复有用。
 *
 * 令牌不进日志，也不进 stdout：ACP 那一侧的 stdout 上只有 ACP 帧（`TRD.md` §17.1），日志一律
 * 走调用方给的那个去处。
 */
function localTokenOf(paths: HostPaths): string {
  const token = localToken(paths.tokenFile);
  if (token === "") {
    throw new Error(`Cannot present the host token: "${paths.tokenFile}" holds none`);
  }
  return token;
}

/**
 * 盘上那一刻记着的那一台 —— 但只在它说的正是 `url` 这个地址时。
 *
 * `current()` 与「旧地址自己回来了」那一支都要一份**现读**的记录：同一个地址上可能已经不是同一个进程
 * （旧那台被杀、新那台占了同一个端口），pid、版本、起来那一刻都要跟着换。而盘上那份说的可能是别处
 * 另一台（同一个数据根上又起了一台、我们却还停在旧那一条上），那一份不能当成「我连着的这一台」——
 * 于是对不上就答 `undefined`，由调用方退回手上那一份。
 *
 * 读不动就照着抛：`readHostFile` 只把「文件不在」折成 `undefined`，而「读不了」（EACCES、路径中间
 * 某一段不是目录）不是「没有谁在服务」。
 */
function recordedAt(paths: HostPaths, url: string): HostFileInfo | undefined {
  const found = readHostFile(paths.hostFile);
  return found?.url === url ? found : undefined;
}

/**
 * 「旧地址自己回来了」那一支要交出去的那一份：{@link recordedAt} 现读的那一台，读不到对得上的就用手上
 * 这一份。
 *
 * 读盘本身出错也不拦着「接回来了」这件事往外说：那一处只记一行，接回照样叫 —— 界面等的是一次接回，
 * 不是一份最新的 pid。手上那一份的地址是对的，只是 pid 与版本停在连上它的那一刻。
 */
function refreshed(
  paths: HostPaths,
  url: string,
  held: HostFileInfo,
  log: (line: string) => void,
): HostFileInfo {
  try {
    return recordedAt(paths, url) ?? held;
  } catch (cause) {
    log(
      `reading ${paths.hostFile} failed: ${describe(cause)}; keeping the record of ${url} we already ` +
        `had (pid ${String(held.pid)})`,
    );
    return held;
  }
}

function describe(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
