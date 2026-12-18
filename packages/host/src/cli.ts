/**
 * 宿主的命令行：六个子命令、数据根与端口的解析、起服务、信号、收尾。
 *
 * 这一层在宿主包里，因为它是**这一台产品的命令行**：用法串、子命令分派、旗标解析、退出码都是产品
 * 对外的样子。业务与默认实现那一侧在 SDK（`@ai-zen/agents-sdk/host` 的数据根、版本、pin 与停机次序，
 * `@ai-zen/agents-sdk` 的根与会话，以及成为插件的那两颗出口）：换一个产品（另一套装法、另一组缺省值）
 * 走的还是同一串子命令与同一条收尾路。产品那一侧只剩一件它说得出来的事 —— 这一台的根怎么装配
 * （哪一份库、哪一份字节、哪一份配置、哪个缺省模型，以及这一趟装哪一颗出口），由
 * {@link HostCliDeps.assemble} 交进来，实现在同包的 `index.ts`。
 *
 * 这里会出什么错：把「装配根」也搬进来，命令行就得知道产品用的是 sqlite 还是别的、字节落在哪个目录 ——
 * 那是 `index.ts` 的决定，搬过来之后两边只能靠猜。
 */
import { existsSync } from "node:fs";

import { AcpExit, acpExit } from "@ai-zen/agents-sdk/acp";
import { sendToSession } from "./send/send.js";
import {
  Credentials,
  coreHandlers,
  coreProcedures,
  ensureLocalToken,
  upgrades,
  type App,
  type CredentialRow,
} from "@ai-zen/agents-sdk";
import {
  HostLifecycle,
  hostVersion,
  hostVersions,
  lifecycleHandlers,
  pathsFor,
  resolveDataRoot,
  type HostPaths,
  type Versions,
} from "@ai-zen/agents-sdk/host";
import { isProcessAlive, listen, readHostFile, type Listening } from "@ai-zen/agents-sdk/server";
import {
  hostIdProblem,
  readOrCreateHostId,
  readRelayKey,
  relayKeyProblem,
} from "./relay/identity.js";
import { startRelayLink, type RelayLink } from "./relay/RelayLink.js";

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
  send       deliver one message to a session of the host of this data root
  acp        speak ACP on stdio, on the app of this data root
  token      manage access tokens
  version    print the host version
  --help     print this message

options of serve:
  --ai-zen-dir <path>  data root; defaults to AI_ZEN_DIR, then ~/.ai-zen
  --port <number>      listen port; 0 picks a free one; defaults to ${DEFAULT_PORT}
  --host <address>     listen address; defaults to ${LOOPBACK}
  --public             listen on every interface (${PUBLIC}); plain WebSocket only, no TLS
  --launcher           the machine has a launcher that reinstalls and restarts this host after an upgrade
  --relay <url>        dial this relay and register under the relay id; wss:// (ws:// only to loopback)
  --relay-id <id>      relay id to register under; defaults to <ai-zen-dir>/v2/run/relay-id, minted once
  --relay-key <key>    pre-shared relay key; defaults to reading <ai-zen-dir>/v2/run/relay.key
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
  readonly launcher: boolean;
  /** `--relay <url>`：不给就是本机那一档（不连中转）；给了才起拨号线 */
  readonly relay: string | undefined;
  readonly relayId: string | undefined;
  readonly relayKey: string | undefined;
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
  return { dataRoot, host, port, launcher, relay, relayId, relayKey };
}

/** 经中转那一路要的那几样：地址（去掉尾斜杠的基）、登记用的 id、预共享密钥 */
interface RelayDial {
  readonly url: string;
  readonly hostId: string;
  readonly hostKey: string;
}

/** `ws://` 只给回环：公网那一跳只走 `wss://`（PM 2026-12-16 裁决；同机反代与自测也要那一格） */
const RELAY_LOOPBACK_HOSTS: ReadonlySet<string> = new Set([
  "127.0.0.1",
  "::1",
  "[::1]",
  "localhost",
]);

/**
 * `--relay` 那个地址归一成「基地址」（不带尾斜杠）：三条判据全当场退 2 ——
 * - scheme 只认 `wss://`；`ws://` 只在主机是回环时收（明文拖上公网等于把整条隧道摊开）；
 * - 不带 query / hash（那是给某一次请求的，不是一台中转的身份）；
 * - path 只当前缀（`wss://relay.example.com/ai-zen` → 拨到 `<前缀>/c` 与 `<前缀>/a`）。
 */
function relayBaseOf(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new UsageError(`Cannot read --relay: "${raw}" is not an address`);
  }
  if (url.search !== "" || url.hash !== "") {
    throw new UsageError(
      "Cannot read --relay: give the base address only, without query or fragment",
    );
  }
  const scheme = url.protocol.replace(/:$/, "");
  if (scheme === "ws") {
    if (!RELAY_LOOPBACK_HOSTS.has(url.hostname)) {
      throw new UsageError(
        `Cannot read --relay: plain ws:// is only for a loopback relay (127.0.0.1 / ::1 / localhost), not "${url.hostname}"; use wss://`,
      );
    }
  } else if (scheme !== "wss") {
    throw new UsageError(`Cannot read --relay: "${raw}" is not a ws:// or wss:// address`);
  }
  return url.href.replace(/\/+$/, "");
}

function relayHostIdOf(options: ServeOptions, paths: HostPaths): string {
  if (options.relayId === undefined) return readOrCreateHostId(paths.relayIdFile);
  const problem = hostIdProblem(options.relayId.trim());
  if (problem !== null) throw new UsageError(problem);
  return options.relayId.trim();
}

/**
 * `--relay-key` 与 `<数据根>/v2/run/relay.key` **只能给一个**：两个都在就是两个都在定同一件事（同 `--public` 与
 * `--host` 那一条），都没给也是一次用法错（句子点名两个来源）。
 */
function relayKeyOf(options: ServeOptions, paths: HostPaths): string {
  if (options.relayKey !== undefined) {
    if (existsSync(paths.relayKeyFile)) {
      throw new UsageError(
        `Cannot read command line: --relay-key and "${paths.relayKeyFile}" both give a key, keep one`,
      );
    }
    const problem = relayKeyProblem(options.relayKey);
    if (problem !== null) throw new UsageError(problem);
    return options.relayKey.trim();
  }
  let key: string;
  try {
    key = readRelayKey(paths.relayKeyFile);
  } catch (cause) {
    throw new UsageError(
      `Cannot start with --relay and no key: give --relay-key <key> or put the key in "${paths.relayKeyFile}" (${cause instanceof Error ? cause.message : String(cause)})`,
    );
  }
  const problem = relayKeyProblem(key);
  if (problem !== null) throw new UsageError(problem);
  return key;
}

/**
 * 把 `--relay*` 那三格落成一次拨号要的几样；不给 `--relay` 就是 `undefined`（本机那一档，一个字节都不变）。
 * 返回值：`--relay` 没给时，`--relay-id` / `--relay-key` 给出了是用法错（那两格只属于中转那一路）。
 */
function relayDialOf(options: ServeOptions, paths: HostPaths): RelayDial | undefined {
  if (options.relay === undefined) {
    if (options.relayId !== undefined) {
      throw new UsageError("Cannot read command line: --relay-id needs --relay");
    }
    if (options.relayKey !== undefined) {
      throw new UsageError("Cannot read command line: --relay-key needs --relay");
    }
    return undefined;
  }
  return {
    url: relayBaseOf(options.relay),
    hostId: relayHostIdOf(options, paths),
    hostKey: relayKeyOf(options, paths),
  };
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
    launcher: false,
    exit: { kind: "none" },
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

/** 装配根的现场：数据根下那几个位置、这一份构建自报的三个版本号、往日志写一行 */
export interface AssembleAt {
  readonly paths: HostPaths;
  readonly versions: Versions;
  readonly log: (line: string) => void;
  /**
   * 这一台是不是由「装完包再把它拉起来」的启动方式起的（`serve --launcher`）。
   * `host.initialize` 的 `launcher` 那一格报的就是它；不声明就是 `false`。
   */
  readonly launcher: boolean;
  /**
   * 这一趟起哪个出口。
   *
   * 因为出口是装在这台 App 上的插件而不是命令层起的一条服务（拆在于 `App.install`），所以「装哪一颗」
   * 是装配那一侧的决定；命令层只说得清这一趟是哪一个子命令。
   */
  readonly exit: ExitSelection;
}

/**
 * 这一趟要装的出口：`acp` 那一支装 ACP 出口；`none` 是 `token` 与这一版的 `serve` —— `serve` 的 ws
 * 出口在 `packages/host/src/cli.ts` 的 `serve` 里自己起，还没收成插件。
 */
export type ExitSelection = { readonly kind: "acp" } | { readonly kind: "none" };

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
  // 用法错先于一切（与别的旗标同一个口径：拼错了当场退 2，不先占端口也不先读发现文件）
  const dial = relayDialOf(options, paths);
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
    launcher: options.launcher,
    exit: { kind: "none" },
  });

  /**
   * 停监听那一下只有 `listen` 交还之后才拿得到，而收尾要它、路由器又要收尾那一条过程的实现 ——
   * 于是这一格晚绑。服务起来之前不可能有人叫收尾：`host.shutdown` 得先有一条连接，信号处理在下面。
   */
  let listening: Listening | undefined;
  /** 经中转那一路的拨号线（没给 `--relay` 就是 `undefined`：这一格不动本机那一档） */
  let relay: RelayLink | undefined;
  const lifecycle = new HostLifecycle({
    app,
    paths,
    log: writeStderr,
    stopListening: async () => {
      // 先停中转那一颗（不再收新客户端），再关监听（连回拨进来的那几条一起断）
      await relay?.close();
      await listening?.close();
    },
    closeStore,
    exit: (code) => process.exit(code),
  });

  /*
   * 升级那一颗装在这里，不装在产品清单里（同包 `index.ts` 的 `PRODUCT_PLUGINS`）：它要的是**这个进程**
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
   * 本机实例把能用的那一串交付到 `v2/run/token`：客户端从同一个数据根读走它，不必有人手抄令牌。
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

  /**
   * 经中转那一路：本机监听起来了之后才起（中转不在、密钥不对那一步都是它自己那一层的日志，不影响这一台
   * 起来，也不影响本机直连能用 —— TODO 第 3 条那条边界）。那三行启动五行不动（`ACCEPTANCE.md` 9.3）。
   * 中转每送来一个客户端，它回拨一条 `/a`、把那条 socket 交给 `listening.accept` —— 与本地监听同一扇门。
   */
  if (dial !== undefined) {
    relay = await startRelayLink({
      url: dial.url,
      hostId: dial.hostId,
      hostKey: dial.hostKey,
      hostVersion: hostVersion(),
      accept: (socket) => listening?.accept(socket),
      log: writeStderr,
    });
  }

  await waitForSignal();
  /*
   * 信号这一路与 `host.shutdown` 是同一趟收尾（单飞）：停监听 → `app.stop()` → 清发现文件 →
   * 关库。分两处各写一遍的话，「按 Ctrl-C 关掉」与「客户端叫它关掉」迟早不一样。
   * 库要在服务收完之后关：这时没有谁还在往里写。开着 WAL 的时候磁盘上会多出
   * ai-zen.db-wal 与 ai-zen.db-shm 两个文件，那是正常的；正常收尾时它们会被合回主库文件。
   */
  await lifecycle.stop();
  return 0;
}

/**
 * `acp` 那一支：同样的 `assemble` 与 `start`，只是这一趟装的是 ACP 出口，而它等的是「对端关掉 stdin」
 * 而不是一个中断信号。
 *
 * 两条这一支特有的事：
 * - 它不自己装根 —— `acpExit()` 是装配那一侧按 `exit` 装上去的，因此命令层只按名字取那一颗服务；
 * - 取不到就报错（而不是当作等完了）：`app.module("acp")` 答 `undefined` 说的是「这一趟没有装 ACP
 *   出口」，继续往下跑会白白以 0 收场，而编辑器那边只看到一条莫名的断开。
 */
async function runAcpExit(dataRoot: string, deps: HostCliDeps): Promise<number> {
  const paths = pathsFor(dataRoot);
  const { app, closeStore } = await deps.assemble({
    paths,
    versions: hostVersions(),
    log: writeStderr,
    launcher: false,
    exit: { kind: "acp" },
  });
  try {
    await app.start();
    const exit = app.module<AcpExit>("acp");
    if (exit === undefined) {
      throw new Error('Cannot run "acp": the assembled app installed no ACP exit (app.acp)');
    }
    await exit.closed;
  } finally {
    await app.stop();
    closeStore();
  }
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
 * `argv` 是 `process.argv.slice(2)`：解析、分派、认用法错都在这一层，`assemble` 用在 `serve`、`acp` 与
 * `token` 那三支上 —— `version` 与 `send` 都不装根（`send` 连的是已经起来的那一台）。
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
    if (command === "serve") return await serve(parseOptions(options, true), deps);
    if (command === "acp") return await runAcpExit(parseOptions(options, false).dataRoot, deps);
    if (command === "send") return await runSend(parseSendCommand(options));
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
