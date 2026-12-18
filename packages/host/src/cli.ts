/**
 * 宿主那一层的命令行：几个子命令、数据根与端口的解析、拉起 App、信号、收尾。
 *
 * 这一层面对的是两样东西：**这一台 App**（后台服务，一份数据根上只一台）与**一次性的命令**（启动器、
 * 客户端）。除了 `app` 那一支（App 本体，由别的子命令 spawn 起来）与 `token`（只开那份库），其余每一支
 * 都是同一串：「确保 App 在跑」→ 干这一条命令的活 → 退。前台被杀不带走 App。
 *
 * 业务与默认实现那一侧在 SDK（`@ai-zen/agents-sdk/host` 的数据根、版本、pin 与停机次序，
 * `@ai-zen/agents-sdk` 的根与会话，以及成为插件的那两颗出口）：产品那一侧只剩一件它说得出来的事 ——
 * 这一台的根怎么装（哪一份库、哪一份字节、哪一份配置、哪个缺省模型），由 {@link HostCliDeps.assemble}
 * 交进来，实现在同包的 `index.ts`。
 *
 * 这里会出什么错：把「装配根」也搬进来，命令行就得知道产品用的是 sqlite 还是别的、字节落在哪个目录 ——
 * 那是 `index.ts` 的决定，搬过来之后两边只能靠猜。
 */
import { sendToSession } from "./send/send.js";
import { ensureApp, runningApp } from "./app/ensure.js";
import { pipeAcp } from "./acp/pipe.js";
import {
  Credentials,
  LOOPBACK_ADDRESS,
  SqliteStore,
  systemClock,
  type App,
  type CredentialRow,
  type RelayDial,
} from "@ai-zen/agents-sdk";
import {
  hostVersion,
  hostVersions,
  pathsFor,
  resolveDataRoot,
  type HostPaths,
  type Versions,
} from "@ai-zen/agents-sdk/host";
import { connectHostApi, localToken } from "@ai-zen/agents-sdk/server-client";
import { relayDialOf, type RelayDial as RelayTarget } from "./relay/dial.js";
import { startRelayLink } from "./relay/RelayLink.js";
import { UsageError } from "./usage.js";

/** `--public` 的地址：所有网卡。
 *
 * 对外监听只说文明文 WebSocket，**不提供 TLS** —— 要加密就在前面套一层反向代理。这一行就是那条
 * 约束的全部：这里没有第三个开关，也不会有。
 */
const PUBLIC = "0.0.0.0";
/** 缺省端口：本机实例一直在这里，客户端不问也能找到 */
const DEFAULT_PORT = 8790;
/**
 * 不带端口旗标的那几条命令（`acp` / `send` / `stop`）拉起 App 时给它的那一格。
 *
 * 给 `0` 而不是缺省那个数：端口是写进发现文件的，客户端（包括本仓的其它命令）靠那一份找它，所以
 * 固定端口只是个偏好 —— 而本机上固定那份很容易被另一份数据根上的 App 占了。
 */
const SPAWN_FLAGS: readonly string[] = ["--port", "0"];

const USAGE = `usage: agents-host <command> [options]

commands:
  serve      make sure the app of this data root is running
  stop       shut the app of this data root down
  send       deliver one message to a session of the app of this data root
  acp        speak ACP on stdio, on the app of this data root
  token      manage access tokens
  version    print the host version
  --help     print this message

options of serve:
  --ai-zen-dir <path>  data root; defaults to AI_ZEN_DIR, then ~/.ai-zen
  --port <number>      listen port; 0 picks a free one; defaults to ${DEFAULT_PORT}
  --host <address>     listen address; defaults to ${LOOPBACK_ADDRESS}
  --public             listen on every interface (${PUBLIC}); plain WebSocket only, no TLS
  --launcher           the machine has a launcher that reinstalls and restarts this host after an upgrade
  --relay <url>        dial this relay and register under the relay id; wss:// (ws:// only to loopback)
  --relay-id <id>      relay id to register under; defaults to <ai-zen-dir>/v2/run/relay-id, minted once
  --relay-key <key>    pre-shared relay key; defaults to reading <ai-zen-dir>/v2/run/relay.key
  --help               print this message

options of stop:
  --ai-zen-dir <path>  data root; defaults to AI_ZEN_DIR, then ~/.ai-zen
  --help               print this message

options of send:
  --session <id|name>      the session to deliver to; its id, or its name when exactly one session has it
  --priority <high|low>    delivery priority; defaults to high
  --source <label>         where the message comes from; without it the message reads as the user's own
  --idempotency-key <key>  re-sending with the same key and the same body adds no second message
  --ai-zen-dir <path>      data root; defaults to AI_ZEN_DIR, then ~/.ai-zen
  --help                   print this message

  everything after -- is the message body, joined into one message by single spaces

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

/** 调用方式用错那个类型在 `usage.ts`：`relay/dial.ts` 那三个旗标的判据也要抛它 */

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
  readonly launcher: boolean;
  /** `--relay <url>`：不给就是本机那一档（不连中转）；给了才起拨号线 */
  readonly relay: string | undefined;
  readonly relayId: string | undefined;
  readonly relayKey: string | undefined;
  /** 用户自己给了 `--host` / `--port`（或 `--public`）：只有给了的才转给 App */
  readonly hostAsked: boolean;
  readonly portAsked: boolean;
}

/**
 * 三个子命令（`serve` / `app` / `acp`）共用的选项。`--ai-zen-dir` 决定它们说的是不是同一份库、同一份
 * 发现文件；监听地址与端口只有 `serve` 与 `app` 有，`acp` 拿到一台 App 之后按发现文件上的地址连，
 * 自己不绑端口。`--public` 与 `--host` 同时给是一次用法错：两个都在定同一件事，按其中一个跑都是猜
 * 用户的意思。
 */
function parseOptions(options: readonly string[], acceptListen: boolean): ServeOptions {
  let dataRoot = resolveDataRoot();
  let host = LOOPBACK_ADDRESS;
  let port = DEFAULT_PORT;
  let publicAsked = false;
  let hostAsked = false;
  let portAsked = false;
  let launcher = false;
  let relay: string | undefined;
  let relayId: string | undefined;
  let relayKey: string | undefined;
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
    if (acceptListen && flag === "--launcher") {
      launcher = true;
      continue;
    }
    if (acceptListen && flag === "--relay") {
      if (value === undefined) throw new UsageError("Cannot read --relay: no address follows");
      if (value.trim() === "") throw new UsageError("Cannot read --relay: the address is empty");
      relay = value;
      at += 1;
      continue;
    }
    if (acceptListen && flag === "--relay-id") {
      if (value === undefined) throw new UsageError("Cannot read --relay-id: no id follows");
      relayId = value;
      at += 1;
      continue;
    }
    if (acceptListen && flag === "--relay-key") {
      if (value === undefined) throw new UsageError("Cannot read --relay-key: no key follows");
      relayKey = value;
      at += 1;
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
      hostAsked = true;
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
      portAsked = true;
      at += 1;
      continue;
    }
    throw new UsageError(`Cannot read command line: unknown option "${flag}"`);
  }
  return { dataRoot, host, port, launcher, relay, relayId, relayKey, hostAsked: hostAsked || publicAsked, portAsked };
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
 * 这一趟**不是一台 App**：凭证那一域要的只有那份库与一只钟（`Credentials` 的 `CredentialsDeps`），
 * 所以这里直接开库，不经 `assemble` / `new App`，也就不抢 `<数据根>/v2/run/app.lock` —— 宿主起着
 * 的时候也要能造一串给要连的设备（ACCEPTANCE 9.3 那第五行说的正是那个时候）。
 * 明文只往 stdout 写一次，`create` 那一支的其余几行说的是同一件事（它不会再出现第二次）。
 * 这里会出什么错：把明文连同别的输出一起拼进一行日志或错误句子 —— 那句一旦落到 stderr，
 * 库里只存摘要这件事就白做了；或者把这一趟也做成一台 App，于是凡有一台宿主在服务的数据根上就再也
 * 造不出凭证。
 */
async function runToken(command: TokenCommand): Promise<number> {
  const paths = pathsFor(command.dataRoot);
  // 库在构造那一刻就开好了（`openSchema`：旧格式的那一份当场改名留档），与 `serve` / `acp` 那一趟
  // 开的同一份库，只是这一趟不装根、不起任何服务
  const store = new SqliteStore(paths.databaseFile);

  try {
    const credentials = new Credentials({ store, clock: systemClock });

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
    store.close();
  }
}

/** `list` 的一行：id、状态，有备注的再带备注（没备注时留一个空列会让人以为那一格丢了） */
function formatCredential(row: CredentialRow): string {
  const status = row.revokedAt === null ? "valid" : `revoked (${isoTime(row.revokedAt)})`;
  return row.note === "" ? `${row.id}  ${status}` : `${row.id}  ${status}  ${row.note}`;
}

/** `send` 那一支要的几格：投给谁、投什么、往哪个数据根上的宿主投 */
interface SendCommand {
  readonly dataRoot: string;
  readonly session: string;
  readonly content: string;
  readonly priority?: "high" | "low";
  readonly source?: string;
  readonly idempotencyKey?: string;
}

/**
 * `send` 后面的那一串词：`--` 之前是选项，`--` 之后的全部拼成正文。
 *
 * `--` 之后的都当正文：`send --session ops -- "-v"` 里那个以连字符开头的词是要投出去的字，不认 `--`
 * 它就会被当成选项，这一次投出去的是另一句话。
 * 正文按空格拼成一个字符串：命令行本来就把一句话拆成几个词，一个词一段正文是另一种形状，这里没有。
 * 空正文（`--` 后面什么都没有）是一次用法错：它投不进任何会话，而报在宿主那一侧只是同一件事晚一步。
 */
function parseSendCommand(words: readonly string[]): SendCommand {
  const dash = words.indexOf("--");
  if (dash < 0) {
    throw new UsageError('Cannot read command line: the message body goes after "--"');
  }
  const body = words.slice(dash + 1);
  if (body.length === 0) {
    throw new UsageError(
      'Cannot read command line: nothing follows "--", so there is no message body',
    );
  }

  let dataRoot = resolveDataRoot();
  let session: string | undefined;
  let priority: "high" | "low" | undefined;
  let source: string | undefined;
  let idempotencyKey: string | undefined;
  for (let at = 0; at < dash; at += 1) {
    const flag = words[at];
    // 值只在 `--` 之前那一截里找：`--session -- 正文` 里的 `--` 是分隔符，不是会话的 id
    const value = at + 1 < dash ? words[at + 1] : undefined;
    if (flag === "--ai-zen-dir") {
      if (value === undefined) throw new UsageError("Cannot read --ai-zen-dir: no path follows");
      dataRoot = value;
      at += 1;
      continue;
    }
    if (flag === "--session") {
      if (value === undefined) throw new UsageError("Cannot read --session: no id or name follows");
      if (value.trim() === "")
        throw new UsageError("Cannot read --session: the id or name is empty");
      session = value;
      at += 1;
      continue;
    }
    if (flag === "--priority") {
      if (value === undefined) throw new UsageError("Cannot read --priority: no priority follows");
      if (value !== "high" && value !== "low") {
        throw new UsageError(`Cannot read --priority: "${value}" is not one of "high" or "low"`);
      }
      priority = value;
      at += 1;
      continue;
    }
    if (flag === "--source") {
      if (value === undefined) throw new UsageError("Cannot read --source: no label follows");
      // 空串不在这里判：那一格要么不给、要么给一个非空的标签，判据在宿主那一侧（`session.push`）
      source = value;
      at += 1;
      continue;
    }
    if (flag === "--idempotency-key") {
      if (value === undefined)
        throw new UsageError("Cannot read --idempotency-key: no key follows");
      idempotencyKey = value;
      at += 1;
      continue;
    }
    throw new UsageError(`Cannot read command line: unknown option "${flag}"`);
  }
  if (session === undefined) {
    throw new UsageError("Cannot run send: --session names the session to deliver to");
  }
  return {
    dataRoot,
    session,
    content: body.join(" "),
    ...(priority === undefined ? {} : { priority }),
    ...(source === undefined ? {} : { source }),
    ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
  };
}

/**
 * `send` 那一条子命令：一句话投给一段会话，回执一行 JSON 走 stdout。
 *
 * 回执那两格与 `session.push` 的出参逐字同形（`{ sessionId, messageId }`）：投给的那一段与这一条消息
 * 的 id —— 定时任务认的是后一格。一行一份 JSON 是给脚本读的，人读那一行也读得懂。
 *
 * 投不进去的那一句走 stderr，退出码 1（用法错在 `runHostCli` 那个 catch 里，是 2）。失败也回 0
 * 的话，定时任务会以为这句话投进去了。
 * 这里会出什么错：把宿主那一句重拼一遍再打出去 —— 那一句里带着两个数与哪一个字段不对，重拼就会
 * 丢掉一半。
 */
async function runSend(command: SendCommand): Promise<number> {
  // `send` 先确定那一台 App 在跑（它可能不在：没人起过），再投；投不进去的那一句在 `sendToSession` 那一层
  await ensureApp(command.dataRoot, SPAWN_FLAGS);
  const outcome = await sendToSession(command);
  if (!outcome.ok) {
    writeStderr(outcome.sentence);
    return 1;
  }
  process.stdout.write(
    `${JSON.stringify({ sessionId: outcome.sessionId, messageId: outcome.messageId })}\n`,
  );
  return 0;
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
 * 只有这一件命令行说不出来 —— 其余（子命令、端口、信号、收尾、出网）都在这一层里。
 */
export interface HostCliDeps {
  readonly assemble: (at: AssembleAt) => AssembledApp | Promise<AssembledApp>;
}

/**
 * 装配根的现场：数据根下那几个位置、这一份构建自报的三个版本号、往日志写一行，以及**这一台 App 的
 * 那个口子要的几格**（监听地址、端口、中转、两个进程能力）。
 *
 * 没有「这一趟开哪一扇门」那一格：一份数据根上只有一台 App，它自己开 ws 那个口子（`TrpcServe.start`），
 * 而 ACP 那个口子不预先开 —— 谁 `acp.attach` 就在它上面开一条。
 */
export interface AssembleAt {
  readonly paths: HostPaths;
  readonly versions: Versions;
  readonly log: (line: string) => void;
  /**
   * 这一台是不是由「装完包再把它拉起来」的启动方式起的（`serve --launcher`）。
   * `host.initialize` 的 `launcher` 那一格报的就是它；不声明就是 `false`。
   */
  readonly launcher: boolean;
  /** 监听地址（`--host` / `--public` 的解析结果） */
  readonly host: string;
  /** 监听端口（`--port` 的解析结果；`0` 表示由系统挑一个） */
  readonly port: number;
  /** 中转那一路（`--relay*` 归一之后再接成拨号那一格）；本机那一档是 `undefined` */
  readonly relay: RelayDial | undefined;
  /**
   * `upgrades` 那一颗要的进程能力：模块只说「请以这个码退」（75），而 `process.exit` 只有这个进程做得到。
   */
  readonly requestExit: (code: number) => void;
  /**
   * `host.shutdown` 那一条过程要的进程能力：那一条只说「请把这台宿主关掉」，而收尾与退出只有这个进程
   * 做得到（ws 出口把它接在自己的 `handlers` 上）。
   */
  readonly requestShutdown: () => void;
}

/** 装好的根，外加关它那一下：收尾最后一步关的必须是装配时开的那个库 */
export interface AssembledApp {
  readonly app: App;
  readonly closeStore: () => void;
}

/**
 * 这一趟的收尾与退出，三支共用。
 *
 * `stop()` 只跑一趟（第二次拿到同一句 promise）：`App.stop()` 本身已经是单飞，而 `closeStore` 不是 ——
 * 关两次库是这一层要担的心。
 *
 * `requestShutdown` 与 `requestExit` 分开两格而不是并成一格，因为收尾失败时两者给的退出码不同：正常
 * 关闭失败是 1（那一次关闭没做成），升级那一路失败仍是它给的那个码（pin 已经写上，拉起那一侧要的正是
 * 这个进程让开）。两格都推后一拍（`setImmediate`）再退出：`host.shutdown` 与 `host.upgrade` 的答复此刻
 * 还在写回的路上，而收尾会把连接断掉、把库关掉。
 */
interface Lifetime {
  attach(app: App, closeStore: () => void): void;
  stop(): Promise<void>;
  requestShutdown(): void;
  requestExit(code: number): void;
}

function lifetimeOf(): Lifetime {
  /** 装配交回来的那一台要收尾的那两样（开门那一格不归它管）：`attach` 之前是 `undefined`，而两个
   * `request*` 只会在服务起来之后才被叫 */
  let target: Pick<AssembledApp, "app" | "closeStore"> | undefined;
  let closing: Promise<void> | undefined;

  const stop = (): Promise<void> =>
    (closing ??= (async () => {
      if (target === undefined) throw new Error("Cannot stop: nothing has been assembled yet");
      await target.app.stop();
      target.closeStore();
    })());

  const exitAfterStop = (code: number, failureCode: number, what: string): void => {
    setImmediate(() => {
      void stop().then(
        () => process.exit(code),
        (error: unknown) => {
          writeStderr(
            `${what} did not complete: ${error instanceof Error ? error.message : String(error)}`,
          );
          process.exit(failureCode);
        },
      );
    });
  };

  return {
    attach: (app, closeStore) => {
      target = { app, closeStore };
    },
    stop,
    requestShutdown: () => exitAfterStop(0, 1, "Shutdown"),
    requestExit: (code) => exitAfterStop(code, code, "Upgrade shutdown"),
  };
}

/**
 * 这一台数据根上的 App 本体：它自己开 ws 那个口子（`app.trpc.start`：绑端口、写发现文件、交令牌、打五行），
 * 一直服务到收到一次中断信号或者有人叫它关（`host.shutdown`）。
 *
 * 它不是启动器那一支：别的子命令把它 spawn 起来（detached、自成一个进程组、stdio 不继承它们），
 * 日志落在 `<数据根>/v2/logs/app.log`。前台被杀不带走它，所以这一支里没有「跟启动器一同进退」那一条路。
 */
async function runApp(options: ServeOptions, deps: HostCliDeps): Promise<number> {
  const paths = pathsFor(options.dataRoot);
  // 用法错先于一切（与别的旗标同一个口径：拼错了当场退 2，不先占端口也不先读发现文件）
  const relay = relayDialOf(options, paths);

  const lifetime = lifetimeOf();
  const { app, closeStore } = await deps.assemble({
    paths,
    versions: hostVersions(),
    log: writeStderr,
    launcher: options.launcher,
    host: options.host,
    port: options.port,
    relay: relay === undefined ? undefined : relayLinkOf(relay, paths),
    requestExit: lifetime.requestExit,
    requestShutdown: lifetime.requestShutdown,
  });
  lifetime.attach(app, closeStore);
  try {
    await app.start();
    await waitForSignal();
  } finally {
    await lifetime.stop();
  }
  return 0;
}

/**
 * `serve`：确保这一份数据根上的 App 在跑。
 *
 * 它**不再前台常驻**：本就在跑就报一句 `nothing to do`（退 0），不在就拉起一台、等它把发现文件写出来，
 * 然后报它的地址与日志在哪儿（启动五行在 App 自己那份日志里）。
 *
 * 为什么把监听地址与端口转给 App：那几格只有这一条命令说得出来（`--port 0` 这种）。它们照原样进
 * App 的命令行，这一层不自己绑端口。
 */
async function serve(options: ServeOptions, deps: HostCliDeps): Promise<number> {
  // 用法错先于一切（与别的旗标同一个口径：拼错了当场退 2，不拉起任何东西）
  relayDialOf(options, pathsFor(options.dataRoot));
  const ensured = await ensureApp(options.dataRoot, appFlagsOf(options));
  if (ensured.started) {
    writeStderr(`serving at ${ensured.url} (pid ${ensured.pid}, data root ${options.dataRoot})`);
    writeStderr(`logs: ${ensured.logFile}`);
    return 0;
  }
  writeStderr(
    `already serving at ${ensured.url} (pid ${ensured.pid}, data root: ${options.dataRoot}): nothing to do`,
  );
  return 0;
}

/**
 * 把一条命令手里那几格转给 App（它自己那一串参数）：命令行旗标怎么拼，App 那一支就怎么读。
 *
 * 只转用户自己给了的那几格，端口不给时就给 `0`：地址与端口是写进发现文件的，客户端从来不猜端口
 * （它们读 `host.json`）—— 而本机上固定那份很容易被另一份数据根上的 App 占了。
 */
function appFlagsOf(options: ServeOptions): string[] {
  const flags = ["--port", options.portAsked ? String(options.port) : "0"];
  if (options.hostAsked) flags.push("--host", options.host);
  if (options.launcher) flags.push("--launcher");
  if (options.relay !== undefined) flags.push("--relay", options.relay);
  if (options.relayId !== undefined) flags.push("--relay-id", options.relayId);
  if (options.relayKey !== undefined) flags.push("--relay-key", options.relayKey);
  return flags;
}

/** 中转那一路：归一好的那三格接成插件要的那一格函数（拨号正文在 `relay/RelayLink.ts`） */
function relayLinkOf(relay: RelayTarget, paths: HostPaths): RelayDial {
  return (accept, log) =>
    startRelayLink({
      url: relay.url,
      hostId: relay.hostId,
      hostKey: relay.hostKey,
      hostVersion: hostVersion(),
      accept,
      log,
    });
}

/**
 * `acp`：确保 App 在跑，再把这一根 stdio 上的 ACP 帧原样接到它上面那道口子上（`acp.attach` / `acp.frame`）。
 *
 * 这一支**不造 App**：一份数据根上只许一台，编辑器开两个就是同一台 App 上的两条连接（一条收场只拆
 * 它自己）。前台被杀只带走这一根管子，App 与别的连接照旧在。
 */
async function runAcpExit(dataRoot: string): Promise<number> {
  const app = await ensureApp(dataRoot, SPAWN_FLAGS);
  const outcome = await pipeAcp({ dataRoot, url: app.url });
  if (!outcome.ok) {
    writeStderr(outcome.sentence);
    return 1;
  }
  return 0;
}

/**
 * `stop`：把这台 App 关掉（`host.shutdown`），等它自己收尾 —— 发现文件与锁都归它清。
 *
 * 不在跑就没有什么要关的：这一句不是错，退 0。而这里**不拉起一台来关它**：那正是「为了停而先起」的
 * 荒谬事。
 */
async function runStop(dataRoot: string): Promise<number> {
  const running = await runningApp(dataRoot);
  if (running === undefined) {
    writeStderr(`no app is running on this data root (${dataRoot}): nothing to stop`);
    return 0;
  }
  const paths = pathsFor(dataRoot);
  const token = localToken(paths.tokenFile);
  if (token === "") {
    writeStderr(`Cannot present an app token: "${paths.tokenFile}" holds none`);
    return 1;
  }
  const connected = await connectHostApi(running.url, { token });
  try {
    await connected.api["host.shutdown"].mutate();
  } finally {
    await connected.close();
  }
  writeStderr(`stopped the app at ${running.url} (pid ${running.pid})`);
  return 0;
}

/** `version` 子命令报的那一行；它与发现文件里 `version` 那一格是同一个数 */
async function printVersion(): Promise<number> {
  process.stdout.write(`${hostVersion()}\n`);
  return 0;
}

/**
 * 有没有人要一份用法：只找 `--` 之前那一截。
 *
 * `send` 的正文在 `--` 之后，那一截里的 `--help` 是要投出去的字，认成「要一份用法」就把这一句吞了，
 * 而退出码还是 0 —— 一条假成功。
 */
function helpAsked(argv: readonly string[]): boolean {
  const dash = argv.indexOf("--");
  return (dash < 0 ? argv : argv.slice(0, dash)).includes("--help");
}

/**
 * 跑一条命令行，交回退出码（调用方把它交给 `process.exitCode`）。
 *
 * `argv` 是 `process.argv.slice(2)`：解析、分派、认用法错都在这一层。`assemble` 只用在 `app` 那一支上
 * （App 本体）：其余每一条命令要么拉起那台 App、要么连上去，而 `token` 只开那份库。
 *
 * 这里会出什么错：用法错（参数认不出、端口不是数字、`revoke` 缺 id）与运行期失败必须分得开 ——
 * 前者回 2 并打用法，后者回 1 并把栈打出来。混成一个码，脚本就只能靠句子猜是哪一种。
 */
export async function runHostCli(argv: readonly string[], deps: HostCliDeps): Promise<number> {
  if (helpAsked(argv)) {
    process.stdout.write(USAGE);
    return 0;
  }

  try {
    const { command, options } = splitCommand(argv);
    if (command === "app") return await runApp(parseOptions(options, true), deps);
    if (command === "serve") return await serve(parseOptions(options, true), deps);
    if (command === "stop") return await runStop(parseOptions(options, false).dataRoot);
    if (command === "acp") return await runAcpExit(parseOptions(options, false).dataRoot);
    if (command === "send") return await runSend(parseSendCommand(options));
    if (command === "version") return await printVersion();
    if (command === "token") return await runToken(parseTokenCommand(options));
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
