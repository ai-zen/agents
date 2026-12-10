/** 宿主的命令行入口：五个子命令，装配根之后把其余交给 SDK。 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import {
  App,
  ChatCompletionsModel,
  FileBlobs,
  SqliteStore,
  builtinSource,
  type ConfigFile,
} from "@ai-zen/agents-sdk";
import { runAcp } from "./acp/acp.js";
import { serveHost } from "./api/server.js";
import { clearHostFile, isProcessAlive, readHostFile, writeHostFile } from "./hostFile.js";
import { pathsFor, resolveDataRoot } from "./paths.js";
import { hostVersion } from "./version.js";

/** 本机实例只监听回环地址；对外监听要等 --public 那一笔 */
const LOOPBACK = "127.0.0.1";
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

options of acp:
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
  readonly port: number;
}

/**
 * 两个子命令共用的选项。`--ai-zen-dir` 决定它们说的是不是同一份库、同一份发现文件；
 * 端口只有 `serve` 有，`acp` 拿到一台宿主之后按发现文件上的地址连，自己不绑端口。
 */
function parseOptions(options: readonly string[], acceptPort: boolean): ServeOptions {
  let dataRoot = resolveDataRoot();
  let port = DEFAULT_PORT;
  for (let at = 0; at < options.length; at += 1) {
    const flag = options[at];
    const value = options[at + 1];
    if (flag === "--ai-zen-dir") {
      if (value === undefined) throw new UsageError("Cannot read --ai-zen-dir: no path follows");
      dataRoot = value;
      at += 1;
      continue;
    }
    if (acceptPort && flag === "--port") {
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
  return { dataRoot, port };
}

/**
 * 配置文件那一份读写口：读文件、写文件，文件不在就给一份空文档。
 * 归一化与出厂恢复不在这里 —— 那是 ConfigManager 的事，还没搬进来，因此今天读到什么就是什么。
 * 这里会出什么错：写回去的是调用方给的整份文档，谁少给一格，磁盘上那一格就没了。
 */
function configFileAt(path: string): ConfigFile {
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
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, `${JSON.stringify(document, null, 2)}\n`, "utf8");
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
 * 这台宿主用的模型：地址与钥匙从环境变量读，两样都在才有模型。
 * 只在数据根里那份配置一个键都没有时兜底：那种宿主没有 `models` 可解析，环境变量是唯一还知道
 * 该连哪儿的东西。有配置时走配置里的三级解析，这一台不参与。
 * 这里会出什么错：只给了一半就当模型可用，请求会打到空地址上，失败句子说的是「连接被拒」，
 * 与真正的原因（端点没配）隔了一层。
 */
function modelFromEnv(): ChatCompletionsModel | undefined {
  const baseUrl = process.env.FAKE_LLM_URL;
  const apiKey = process.env.FAKE_LLM_KEY;
  if (baseUrl === undefined || baseUrl === "" || apiKey === undefined) return undefined;
  return new ChatCompletionsModel({
    id: "fake-model",
    declaration: { input: ["text"], tools: false },
    baseUrl,
    apiKey,
  });
}

/**
 * 起来一台宿主，一直服务到收到一次中断信号。
 * 第一件事是问「这台机器上已经有宿主在服务吗」：活着的那一台占着端口与库，本进程再起一台只会
 * 两边写同一份库。那是一个正常结果：报出地址就以 0 收场，端口与发现文件一概不碰。
 */
async function serve(options: ServeOptions): Promise<number> {
  const paths = pathsFor(options.dataRoot);
  const found = readHostFile(paths.hostFile);
  if (found !== undefined && isProcessAlive(found.pid)) {
    writeStderr(
      `already serving at ${found.url} (pid ${found.pid}, data root: ${found.dataRoot}): nothing to do`,
    );
    return 0;
  }

  // 行落在数据根下那份库上：宿主重启之后会话与项目还在原处。字节落在数据根下的 `assets/`：
  // 一份字节一份文件，文件名就是它的内容摘要 —— 重启之后素材本身也还在
  const store = new SqliteStore(paths.databaseFile);
  const app = new App({
    store,
    blobs: new FileBlobs(paths.blobDir),
    config: configFileAt(paths.configFile),
    paths,
    model: modelFromEnv(),
  });

  await app.start();
  // 内置工具是这台宿主的第一个来源：没有它，真会话手上就一把工具都没有
  app.sources.register(builtinSource(app));
  const serving = await serveHost({ app, host: LOOPBACK, port: options.port, log: writeStderr });
  writeStderr(`serving ${serving.url} (data root: ${paths.dataRoot})`);
  // 端口真的绑上了才写发现文件：绑不上就抛出去了，磁盘上不会留下一份指着死端口的地址
  writeHostFile(paths.hostFile, {
    pid: process.pid,
    url: serving.url,
    version: hostVersion(),
    dataRoot: paths.dataRoot,
    startedAt: new Date().toISOString(),
  });

  await waitForSignal();
  await app.stop();
  await serving.close();
  // 库要在服务收完之后关：这时没有谁还在往里写。开着 WAL 的时候磁盘上会多出
  // ai-zen.v2.db-wal 与 ai-zen.v2.db-shm 两个文件，那是正常的；正常收尾时它们会被合回主库文件
  store.close();
  // 收尾要把发现文件删掉：留着它，下一个进程会以为这一台还在服务，于是谁也不起
  clearHostFile(paths.hostFile);
  return 0;
}

/** `version` 子命令报的那一行；它与发现文件里 `version` 那一格是同一个数 */
async function printVersion(): Promise<number> {
  process.stdout.write(`${hostVersion()}\n`);
  return 0;
}

async function main(argv: readonly string[]): Promise<number> {
  if (argv.includes("--help")) {
    process.stdout.write(USAGE);
    return 0;
  }

  try {
    const { command, options } = splitCommand(argv);
    if (command === "serve") return await serve(parseOptions(options, true));
    if (command === "acp") return await runAcp({ dataRoot: parseOptions(options, false).dataRoot });
    if (command === "version") return await printVersion();
    if (command === "token") {
      writeStderr("Cannot run token: it is not implemented yet");
      return 1;
    }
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

process.exitCode = await main(process.argv.slice(2));
