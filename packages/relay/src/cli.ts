/**
 * 中转的命令行：一个 Node 进程，对外只说 `ws://`（TLS 由反向代理终止），进来的是宿主的 `/c`、`/a` 与
 * 客户端 `/h/<hostId>`，外加 `GET /healthz`。
 *
 * 退出码三分（与 `packages/host/src/cli.ts` 同一口径）：`0` 正常停（收到一次 SIGINT / SIGTERM）、
 * `2` 用法错（认不出的选项、`--public` 与 `--host` 同时给、`--key` / `--key-file` 两个都缺或两个都给、
 * 密钥不到 32 字符）、`1` 起不来或运行期失败（端口被占、密钥文件读不动）。
 *
 * 日志只记连接事件与 `hostId`（`RelayOptions.log`）：**不记**密钥、`attachId`、任何一帧的正文。
 */
import { readFileSync } from "node:fs";

import { startRelay } from "./Relay.js";
import { MIN_KEY_LENGTH } from "./protocol.js";

/** 默认端口（PM 2026-12-16 定死为常量，不实测；只给一个数，所以跟宿主那个 8790 不撞） */
const DEFAULT_PORT = 8787;
/** 默认只听回环：对外要么 `--public`、要么前面有一台同机的反代 */
const LOOPBACK = "127.0.0.1";
/** `--public` 的地址：所有网卡。对外只说文明 WebSocket —— 要加密就在前面套一层反代 */
const PUBLIC = "0.0.0.0";

const USAGE = `usage: agents-relay [options]

options:
  --port <number>   listen port; 0 picks a free one; defaults to ${DEFAULT_PORT}
  --host <address>  listen address; defaults to ${LOOPBACK}
  --public          listen on every interface (${PUBLIC}); plain WebSocket only, no TLS
  --key <secret>    the pre-shared key hosts must present; at least ${MIN_KEY_LENGTH} characters
  --key-file <path> read the key from a file instead
  --help            print this message

The relay speaks plain WebSocket and terminates no TLS: put it behind a reverse proxy and hand out
wss:// addresses only. Health check: GET /healthz -> 200 ok.
`;

/** 调用方式用错：认不出的选项、互相冲突的选项、缺一个必须给的数 */
class UsageError extends Error {}

function writeStderr(line: string): void {
  process.stderr.write(`${line}\n`);
}

interface RelayCliOptions {
  readonly host: string;
  readonly port: number;
  readonly key: string | undefined;
  readonly keyFile: string | undefined;
}

function parseArgs(argv: readonly string[]): RelayCliOptions {
  let host = LOOPBACK;
  let port = DEFAULT_PORT;
  let publicAsked = false;
  let key: string | undefined;
  let keyFile: string | undefined;

  for (let at = 0; at < argv.length; at += 1) {
    const flag = argv[at];
    const value = argv[at + 1];
    if (flag === "--public") {
      host = PUBLIC;
      publicAsked = true;
      continue;
    }
    if (flag === "--host") {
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
    if (flag === "--port") {
      if (value === undefined) throw new UsageError("Cannot read --port: no number follows");
      const parsed = Number(value);
      if (value.trim() === "" || !Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
        throw new UsageError(`Cannot read --port: "${value}" is not a port number`);
      }
      port = parsed;
      at += 1;
      continue;
    }
    if (flag === "--key") {
      if (value === undefined) throw new UsageError("Cannot read --key: no secret follows");
      key = value;
      at += 1;
      continue;
    }
    if (flag === "--key-file") {
      if (value === undefined) throw new UsageError("Cannot read --key-file: no path follows");
      keyFile = value;
      at += 1;
      continue;
    }
    throw new UsageError(`Cannot read command line: unknown option "${flag}"`);
  }

  if (key !== undefined && keyFile !== undefined) {
    throw new UsageError("Cannot read command line: give either --key or --key-file, not both");
  }
  if (key === undefined && keyFile === undefined) {
    throw new UsageError("Cannot start the relay without a key: give --key <secret> or --key-file <path>");
  }
  return { host, port, key, keyFile };
}

/** 密钥从命令行或文件里读出来；太短是用法错（2），文件读不动是运行期失败（1） */
function keyOf(options: RelayCliOptions): string {
  const key = options.key ?? readKeyFile(options.keyFile ?? "");
  if (key.trim().length < MIN_KEY_LENGTH) {
    throw new UsageError(`Cannot use this relay key: it must be at least ${MIN_KEY_LENGTH} characters`);
  }
  return key.trim();
}

function readKeyFile(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch (cause) {
    throw new KeyFileError(`Cannot read --key-file "${path}": ${(cause as Error).message}`);
  }
}

/** 密钥文件读不动：跟用法错分开（调用方是运维，得知道是改命令行还是补文件） */
class KeyFileError extends Error {}

/** 挂住到收到一次中断信号；第二次信号走默认处置 */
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

export async function runRelayCli(argv: readonly string[]): Promise<number> {
  if (argv.includes("--help")) {
    process.stdout.write(USAGE);
    return 0;
  }
  try {
    const options = parseArgs(argv);
    const key = keyOf(options);
    const relay = await startRelay({ host: options.host, port: options.port, key, log: writeStderr });
    writeStderr(`listening on ws://${options.host}:${relay.port}`);
    await waitForSignal();
    await relay.close();
    writeStderr("stopped");
    return 0;
  } catch (cause) {
    if (cause instanceof UsageError) {
      writeStderr(cause.message);
      process.stderr.write(USAGE);
      return 2;
    }
    if (cause instanceof KeyFileError) {
      writeStderr(cause.message);
      return 1;
    }
    writeStderr(cause instanceof Error ? (cause.stack ?? cause.message) : String(cause));
    return 1;
  }
}

process.exitCode = await runRelayCli(process.argv.slice(2));
