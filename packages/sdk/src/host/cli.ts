/**
 * 宿主的命令行：五个子命令、数据根与端口的解析、起服务、信号、收尾。
 *
 * 这一层在 SDK 里，因为它与「这一份产品叫什么、装哪些过程」无关：换一个产品（另一套装法、另一组
 * 缺省值）走的还是同一串子命令与同一条收尾路。产品那一侧只剩一件它说得出来的事 —— 这一台的根怎么
 * 装配（哪一份库、哪一份字节、哪一份配置、哪个缺省模型），由 {@link HostCliDeps.assemble} 交进来。
 *
 * 这里会出什么错：把「装配根」也搬进来，SDK 就得知道产品用的是 sqlite 还是别的、字节落在哪个目录 ——
 * 那是 `packages/host` 的决定，搬过来之后两边只能靠猜。
 */
import { readFile } from "node:fs/promises";

import { runAcp } from "../acp/index.js";
import { coreHandlers, coreProcedures } from "../api/coreProcedures.js";
import type { App } from "../app/App.js";
import { writeJsonFile } from "../config/bootstrap.js";
import type { ConfigFile } from "../config/Config.js";
import { Credentials } from "../credential/Credentials.js";
import { ensureLocalToken } from "../credential/local.js";
import type { CredentialRow } from "../credential/records.js";
import { upgrades } from "../plugins/upgrades/index.js";
import { isProcessAlive, listen, readHostFile, type Listening } from "../server/index.js";
import { createHostLifecycle, lifecycleHandlers } from "./lifecycle.js";
import { pathsFor, resolveDataRoot, type HostPaths } from "./paths.js";
import { hostVersion, hostVersions, type Versions } from "./version.js";

/** 本机实例只监听回环地址；`--public` 或 `--host` 才换 */
const LOOPBACK = "127.0.0.1";
/**
 * `--public` 的地址：所有网卡。
 * 对外监听只说文明文 WebSocket，**不提供 TLS** —— 要加密就在前面套一层反向代理。这一行就是那条
 * 约束的全部：这里没有第三个开关，也不会有。
 */
const PUBLIC = "0.0.0.0";
/** 缺省端口：本机实例一直在这里，客户端不问也能找到 */
const DEFAULT_PORT = 8790;

const USAGE = `usage: agents-host <command> [options]

commands:
  serve      run the host until it is told to stop
  acp        speak ACP on stdio, through the host of this data root
  token      manage access tokens
  version    print the host version
  --help     print this message

options of serve:
  --ai-zen-dir <path>  data root; defaults to AI_ZEN_DIR, then ~/.ai-zen
  --port <number>      listen port; 0 picks a free one; defaults to ${DEFAULT_PORT}
  --host <address>     listen address; defaults to ${LOOPBACK}
  --public             listen on every interface (${PUBLIC}); plain WebSocket only, no TLS
  --help               print this message

options of acp:
  --ai-zen-dir <path>  data root; defaults to AI_ZEN_DIR, then ~/.ai-zen
  --help               print this message

commands of token:
  create --note <note>  mint a credential; the token is printed once and only its SHA-256 is kept
  list                  print the credentials of this data root, with their state
  revoke <id>           revoke one; a second revoke says that it already was

options of token:
  --ai-zen-dir <path>  data root; defaults to AI_ZEN_DIR, then ~/.ai-zen
`;

/** 调用方式用错：参数认不出、端口不是数字、多余的位置参数 */
class UsageError extends Error {}

function writeStderr(line: string): void {
  process.stderr.write(`${line}\n`);
}

/** 不带子命令、或第一个词就是一个选项时按 serve 走 */
function splitCommand(argv: readonly string[]): { command: string; options: readonly string[] } {
  const first = argv[0];
  if (first === undefined || first.startsWith("-")) return { command: "serve", options: argv };
  return { command: first, options: argv.slice(1) };
}

interface ServeOptions {
  readonly dataRoot: string;
  readonly host: string;
  readonly port: number;
}

/**
 * 两个子命令共用的选项。`--ai-zen-dir` 决定它们说的是不是同一份库、同一份发现文件；
 * 监听地址与端口只有 `serve` 有，`acp` 拿到一台宿主之后按发现文件上的地址连，自己不绑端口。
 * `--public` 与 `--host` 同时给是一次用法错：两个都在定同一件事，按其中一个跑都是猜用户的意思。
 */
function parseOptions(options: readonly string[], acceptListen: boolean): ServeOptions {
  let dataRoot = resolveDataRoot();
  let host = LOOPBACK;
  let port = DEFAULT_PORT;
  let publicAsked = false;
  for (let at = 0; at < options.length; at += 1) {
    const flag = options[at];
    const value = options[at + 1];
    if (flag === "--ai-zen-dir") {
      if (value === undefined) throw new UsageError("Cannot read --ai-zen-dir: no path follows");
      dataRoot = value;
      at += 1;
      continue;
    }
    if (acceptListen && flag === "--public") {
      host = PUBLIC;
      publicAsked = true;
      continue;
    }
    if (acceptListen && flag === "--host") {
      if (value === undefined) throw new UsageError("Cannot read --host: no address follows");
      if (value.trim() === "") throw new UsageError("Cannot read --host: the address is empty");
      if (publicAsked) {
        throw new UsageError(
          "Cannot read command line: --public already picks the listen address, do not give --host as well",
        );
      }
      host = value;
      at += 1;
      continue;
    }
    if (acceptListen && flag === "--port") {
      if (value === undefined) throw new UsageError("Cannot read --port: no number follows");
      const parsed = Number(value);
      // Number("") 与 Number(" ") 都是 0，端口 0 又是合法值，所以先排除空白串
      if (value.trim() === "" || !Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
        throw new UsageError(`Cannot read --port: "${value}" is not a port number`);
      }
      port = parsed;
      at += 1;
      continue;
    }
    throw new UsageError(`Cannot read command line: unknown option "${flag}"`);
  }
  return { dataRoot, host, port };
}

/** `token` 那三条子命令各自要的几格 */
type TokenCommand =
  | { readonly kind: "create"; readonly dataRoot: string; readonly note: string }
  | { readonly kind: "list"; readonly dataRoot: string }
  | { readonly kind: "revoke"; readonly dataRoot: string; readonly id: string };

/**
 * `token` 后面的那一串词。
 *
 * 只有 `revoke` 收一个位置参数（凭证 id），只有 `create` 收 `--note`：把别的选项给别的子命令是一次
 * 用法错 —— `token list --note x` 的意图无处安放，照跑一遍等于悄悄丢掉用户说的话。
 * 这一条与 `serve` 那两个子命令不共用 `parseOptions`：那边不接受位置参数，这里 `revoke` 必须接受。
 */
function parseTokenCommand(words: readonly string[]): TokenCommand {
  const [sub, ...rest] = words;
  if (sub === undefined) {
    throw new UsageError('Cannot run token: expected one of "create", "list" or "revoke"');
  }
  if (sub.startsWith("-")) {
    // 别把它当成「没有这一条子命令」：用户要写的是 `token list --ai-zen-dir <path>`，
    // 说清了才知道那一句该放前面
    throw new UsageError(`Cannot run token: the subcommand comes first, and "${sub}" is an option`);
  }
  if (sub !== "create" && sub !== "list" && sub !== "revoke") {
    throw new UsageError(`Cannot run token: unknown subcommand "${sub}"`);
  }

  let dataRoot = resolveDataRoot();
  let note = "";
  const positionals: string[] = [];
  for (let at = 0; at < rest.length; at += 1) {
    const word = rest[at];
    const value = rest[at + 1];
    if (word === "--ai-zen-dir") {
      if (value === undefined) throw new UsageError("Cannot read --ai-zen-dir: no path follows");
      dataRoot = value;
      at += 1;
      continue;
    }
    if (word === "--note") {
      if (sub !== "create") {
        throw new UsageError(`Cannot read command line: --note is not an option of "token ${sub}"`);
      }
      if (value === undefined) throw new UsageError("Cannot read --note: no text follows");
      note = value;
      at += 1;
      continue;
    }
    if (word.startsWith("-")) {
      throw new UsageError(`Cannot read command line: unknown option "${word}"`);
    }
    positionals.push(word);
  }

  const [first, ...extra] = positionals;
  if (extra.length > 0) {
    throw new UsageError(`Cannot read command line: unexpected argument "${extra[0]}"`);
  }
  if (sub === "revoke") {
    if (first === undefined)
      throw new UsageError("Cannot run token revoke: missing the credential id");
    return { kind: "revoke", dataRoot, id: first };
  }
  if (first !== undefined) {
    throw new UsageError(`Cannot read command line: unexpected argument "${first}"`);
  }
  return sub === "create" ? { kind: "create", dataRoot, note } : { kind: "list", dataRoot };
}

/** 毫秒折成 ISO：`list` 与 `revoke` 的输出要用它，两处口径不一致就没法对时间 */
function isoTime(at: number): string {
  return new Date(at).toISOString();
}

/**
 * `token` 三条子命令。
 *
 * 库由产品那一侧装（与 `serve` 同一个 `assemble`）：凭证落在同一份库上，这一层不问那是哪一份库。
 * 明文只往 stdout 写一次，`create` 那一支的其余几行说的是同一件事（它不会再出现第二次）。
 * 这里会出什么错：把明文连同别的输出一起拼进一行日志或错误句子 —— 那句一旦落到 stderr，
 * 库里只存摘要这件事就白做了。
 */
async function runToken(command: TokenCommand, deps: HostCliDeps): Promise<number> {
  const paths = pathsFor(command.dataRoot);
  const { app, closeStore } = await deps.assemble({
    paths,
    versions: hostVersions(),
    log: writeStderr,
  });

  try {
    const credentials = new Credentials(app);

    if (command.kind === "create") {
      const { credential, token } = credentials.create(command.note);
      const head = [`Credential: ${credential.id}`];
      if (command.note !== "") head.push(`Note: ${command.note}`);

      process.stdout.write(`${head.join("\n")}\n\n${token}\n\n`);
      process.stdout.write(
        "This token is shown only once; the store keeps only its SHA-256 digest\n",
      );
      process.stdout.write(
        "Hand it to the device that connects, as the token that device presents\n",
      );
      return 0;
    }

    if (command.kind === "list") {
      const rows = credentials.list();
      if (rows.length === 0) {
        process.stdout.write(
          'No credentials yet. Create one with "agents-host token create --note <note>"\n',
        );
        return 0;
      }
      process.stdout.write(`${rows.map(formatCredential).join("\n")}\n`);
      return 0;
    }

    const revoked = credentials.revoke(command.id);
    if (revoked === undefined) {
      writeStderr(`Cannot revoke a credential the store does not have: "${command.id}"`);
      return 1;
    }
    process.stdout.write(`Revoked ${revoked.credential.id}\n`);
    const revokedAt = revoked.credential.revokedAt;
    // 第二次吊销不是错误：这一串本来就已失效，句子说的是「什么时候失效的」
    if (revoked.alreadyRevoked && revokedAt !== null) {
      process.stdout.write(`Already revoked at ${isoTime(revokedAt)}\n`);
    }
    return 0;
  } finally {
    closeStore();
  }
}

/** `list` 的一行：id、状态，有备注的再带备注（没备注时留一个空列会让人以为那一格丢了） */
function formatCredential(row: CredentialRow): string {
  const status = row.revokedAt === null ? "valid" : `revoked (${isoTime(row.revokedAt)})`;
  return row.note === "" ? `${row.id}  ${status}` : `${row.id}  ${status}  ${row.note}`;
}

/**
 * 配置文件那一份读写口：读文件、写文件，文件不在就给一份空文档。
 * 归一化、出厂恢复与托管同步不在这里 —— 那是 `config/bootstrap.ts` 的事，`App.start()` 在第一次
 * 读之前已经跑过那一趟，所以这里读到的是已经播种与同步过的那一份。
 *
 * 落盘用 SDK 的 `writeJsonFile`（同一份「临时文件 + rename」）：配置面现在有写口了
 * （`config.endpoints.create` 那一组 → `Config.patch()` → 这一处），半份 `config.json` 落盘就是
 * 一份读不出来的配置，下一次启动会被当成坏文件改名留档。写它这一步不该由宿主另写一份。
 *
 * 这里会出什么错：写回去的是调用方给的整份文档，谁少给一格，磁盘上那一格就没了 —— 所以 `Config.patch`
 * 先现读磁盘、只盖补丁给出来的那几格（`config/Config.ts` 的 `patch`）。
 */
export function configFileAt(path: string): ConfigFile {
  return {
    async read(): Promise<unknown> {
      try {
        return JSON.parse(await readFile(path, "utf8")) as unknown;
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code === "ENOENT") return {};
        throw cause;
      }
    },
    async write(document: unknown): Promise<void> {
      await writeJsonFile(path, document);
    },
  };
}

/** 挂住到收到一次中断信号；第二次信号走默认处置，不再触发第二遍收尾 */
async function waitForSignal(): Promise<void> {
  await new Promise<void>((resolve) => {
    const finish = (): void => {
      process.off("SIGINT", finish);
      process.off("SIGTERM", finish);
      resolve();
    };
    process.on("SIGINT", finish);
    process.on("SIGTERM", finish);
  });
}

/**
 * 产品那一侧交进来的那一样：怎么装配这一台的根。
 *
 * 只有这一件 SDK 说不出来 —— 其余（子命令、端口、信号、收尾、ACP、出网）都在这一层里。
 */
export interface HostCliDeps {
  readonly assemble: (at: AssembleAt) => AssembledApp | Promise<AssembledApp>;
}

/** 装配根的现场：数据根下那几个位置、这一份构建自报的三个版本号、往日志写一行 */
export interface AssembleAt {
  readonly paths: HostPaths;
  readonly versions: Versions;
  readonly log: (line: string) => void;
}

/** 装好的根，外加关它那一下：收尾第 ⑤ 步关的必须是装配时开的那个库 */
export interface AssembledApp {
  readonly app: App;
  readonly closeStore: () => void;
}

/**
 * 起来一台宿主，一直服务到收到一次中断信号。
 * 第一件事是问「这台机器上已经有宿主在服务吗」：活着的那一台占着端口与库，本进程再起一台只会
 * 两边写同一份库。那是一个正常结果：报出地址就以 0 收场，端口与发现文件一概不碰。
 */
async function serve(options: ServeOptions, deps: HostCliDeps): Promise<number> {
  const paths = pathsFor(options.dataRoot);
  const found = readHostFile(paths.hostFile);
  if (found !== undefined && isProcessAlive(found.pid)) {
    writeStderr(
      `already serving at ${found.url} (pid ${found.pid}, data root: ${found.dataRoot}): nothing to do`,
    );
    return 0;
  }

  /**
   * 装配根交给产品那一侧：哪一份库、哪一份字节、哪一份配置、哪个缺省模型都是产品决定。它连同「怎么
   * 关这个库」一起交回来，是因为收尾第 ⑤ 步关的必须是它开的那个 —— 这一层不问那是什么库。
   */
  const { app, closeStore } = await deps.assemble({
    paths,
    versions: hostVersions(),
    log: writeStderr,
  });

  /**
   * 停监听那一下只有 `listen` 交还之后才拿得到，而收尾要它、路由器又要收尾那一条过程的实现 ——
   * 于是这一格晚绑。服务起来之前不可能有人叫收尾：`host.shutdown` 得先有一条连接，信号处理在下面。
   */
  let listening: Listening | undefined;
  const lifecycle = createHostLifecycle({
    app,
    paths,
    log: writeStderr,
    stopListening: async () => {
      await listening?.close();
    },
    closeStore,
    exit: (code) => process.exit(code),
  });

  /*
   * 升级那一颗装在这里，不装在产品清单里（`packages/host` 的 `PRODUCT_PLUGINS`）：它要的是**这个进程**
   * 的退出能力 —— 模块只说「请以这个码退」，`process.exit` 只有宿主做得到，所以它是 `runHostCli` 装的那
   * 一颗，不是「这一份产品预装什么」那条决定（§12 那条决定是插件清单，这一颗要的是装配现场才拿得到的
   * 一样东西）。
   * 装在最前一拍（`app.start()` 之前）：模块的 `start()` 要在起来那一趟里清掉「正跑着的这一版就是 pin 上
   * 那一版」的老 pin。
   */
  app.install(upgrades({ requestExit: (code) => lifecycle.requestUpgradeExit(code) }));

  await app.start();
  // 内置工具不在这里登记：`App` 构造里已经第一个登记过了（`sources` 的来源次序就是产品次序，
  // 内置最弱、用户工具顶掉它）。宿主再接一次会撞「来源重名」当场抛

  /**
   * 本机实例把能用的那一串交付到 `run/token.v2`：客户端从同一个数据根读走它，不必有人手抄令牌。
   * 对外实例不写这个文件 —— 那台机器上的凭证只能由人现造一串再分发给要连的设备（启动那五行里说的
   * 就是这一件事）。
   *
   * 「本机」按实际监听的地址判，不是按有没有给 `--public`：`--host 127.0.0.1` 交付的是一台只连回环
   * 的宿主，与缺省那一档是同一件事。
   * 位置在 `listen` 之前：写不进去就当场失败，不会先占住端口再说。
   */
  const local = options.host === LOOPBACK;
  if (local) ensureLocalToken(new Credentials(app), paths.tokenFile);

  listening = await listen({
    app,
    host: options.host,
    port: options.port,
    procedures: coreProcedures,
    // 核心表的实现，再盖上宿主自己那一格：`host.shutdown` 要停的是这台进程，它做得到的事 SDK 一件也
    // 做不到（见 `lifecycle.ts` 的头一段）。`host.upgrade` 不在这张表上：它归 `upgrades` 那一颗，由
    // 插件登记进 `app.routes`，`listen` 那一处并进来
    handlers: { ...coreHandlers(app), ...lifecycleHandlers(lifecycle) },
    // 发现文件的位置与那两格产品事实：端口真的绑上了 `listen` 才写，绑不上磁盘上不会留下
    // 一份指着死端口的地址
    discoveryFile: paths.hostFile,
    version: hostVersion(),
    dataRoot: paths.dataRoot,
    log: writeStderr,
  });
  /*
   * 启动之后的五行：地址（`listen` 已打）、版本、发现文件、日志目录、凭证。
   * 凭证那一行说两种事实：本机实例报那个文件的路径（`ensureLocalToken` 刚才确实写过），对外实例报
   * 一句「怎么造一串」—— 对外那台的文件没有人写，报一条永远不出现的路径等于说假话。
   * 这里会出什么错：把地址打进日志而把发现文件写成另一个端口 —— `--port 0` 时只有实际绑上的
   * 那一个数是真地址，两处必须同源（上面那一份 `url`）。
   */
  writeStderr(`version: ${hostVersion()}`);
  writeStderr(`discovery file: ${paths.hostFile}`);
  writeStderr(`logs: ${paths.logs}`);
  writeStderr(
    local
      ? `credential file: ${paths.tokenFile}`
      : 'Run "agents-host token create --note <note>" to mint a credential, then hand it to the device that connects',
  );

  await waitForSignal();
  /*
   * 信号这一路与 `host.shutdown` 是同一趟收尾（单飞）：停监听 → `app.stop()` → 清发现文件 →
   * 关库。分两处各写一遍的话，「按 Ctrl-C 关掉」与「客户端叫它关掉」迟早不一样。
   * 库要在服务收完之后关：这时没有谁还在往里写。开着 WAL 的时候磁盘上会多出
   * ai-zen.v2.db-wal 与 ai-zen.v2.db-shm 两个文件，那是正常的；正常收尾时它们会被合回主库文件。
   */
  await lifecycle.stop();
  return 0;
}

/** `version` 子命令报的那一行；它与发现文件里 `version` 那一格是同一个数 */
async function printVersion(): Promise<number> {
  process.stdout.write(`${hostVersion()}\n`);
  return 0;
}

/**
 * 跑一条命令行，交回退出码（调用方把它交给 `process.exitCode`）。
 *
 * `argv` 是 `process.argv.slice(2)`：解析、分派、认用法错都在这一层，`assemble` 只在 `serve` 与
 * `token` 那两支用得上 —— `version` 与 `acp` 都不装根（`acp` 连的是已经起来的那一台）。
 *
 * 这里会出什么错：用法错（参数认不出、端口不是数字、`revoke` 缺 id）与运行期失败必须分得开 ——
 * 前者回 2 并打用法，后者回 1 并把栈打出来。混成一个码，脚本就只能靠句子猜是哪一种。
 */
export async function runHostCli(argv: readonly string[], deps: HostCliDeps): Promise<number> {
  if (argv.includes("--help")) {
    process.stdout.write(USAGE);
    return 0;
  }

  try {
    const { command, options } = splitCommand(argv);
    if (command === "serve") return await serve(parseOptions(options, true), deps);
    if (command === "acp") return await runAcp({ dataRoot: parseOptions(options, false).dataRoot });
    if (command === "version") return await printVersion();
    if (command === "token") return await runToken(parseTokenCommand(options), deps);
    throw new UsageError(`Cannot read command line: unknown command "${command}"`);
  } catch (cause) {
    if (cause instanceof UsageError) {
      writeStderr(cause.message);
      process.stderr.write(USAGE);
      return 2;
    }
    writeStderr(cause instanceof Error ? (cause.stack ?? cause.message) : String(cause));
    return 1;
  }
}
