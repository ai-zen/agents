/**
 * 用例共用的台面：一份临时数据根、一个真装配起来的根、「那台子进程还在不在」，以及「等到某一格成立」。
 *
 * 为什么要有这一份：五个用例文件要的是同一件事 —— 一份盘上的 `mcp.json`、一个 `App`、一条真的
 * 子进程。抄五遍的话，改一处（比如收尾）要改五处，而漏掉的那一处会让 vitest 跑完之后挂在那里等一个
 * 没人收的子进程。
 *
 * 这里不替 MCP 协议说话：写进盘的是**配置**，起的是真的 `node` 子进程（`test/fixtures/` 里那两台
 * 用官方 `@modelcontextprotocol/server` 搭的服务器），断言读的是它真回的话。替身只有一处 ——
 * {@link toolContext} 造的工具上下文（那一格是内核递进来的，这五个文件都不跑内核）。
 *
 * 这一份是**用例台面**，所以它住在 `test/`，不在 `src/`：生产构建（`tsconfig.json`，`include: ["src"]`）
 * 一个字节都不带它，`dist` 里也就没有它；`tsconfig.test.json` 的 `include` 是 `["src", "test"]`、
 * `rootDir` 是包根，所以用例这边照旧参与类型检查。
 */
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import type { ToolCallContext } from "@ai-zen/agents-core";

import { builtinTools } from "../src/plugins/builtin-tools/index.js";
import { handoff } from "../src/plugins/handoff/index.js";
import { mcp, Mcp } from "../src/plugins/mcp/index.js";
import { peerSessions } from "../src/plugins/peer-sessions/index.js";
import { skills } from "../src/plugins/skills/index.js";
import { subAgents } from "../src/plugins/subagents/index.js";
import { userTools } from "../src/plugins/user-tools/index.js";

import { App, type Paths } from "../src/app/App.js";
import { pathsFor } from "../src/host/paths.js";
import { wsServe } from "../src/server/ws.js";
import type { FactoryDocuments } from "../src/app/seed.js";
import { MemoryBlobs } from "../src/store/MemoryBlobs.js";
import { MemoryStore } from "../src/store/MemoryStore.js";

/** 那两台假服务器：都是官方 server SDK 搭的 stdio 服务器，工具与年款不同 */
export type McpFixture = "official-elicit-server.mjs" | "official-legacy-elicit-server.mjs";

/**
 * 夹具的绝对路径：按这个文件自己的位置算，不按 `process.cwd()` —— cwd 是跑测试的人站在哪儿，
 * 而夹具跟着仓库走。
 */
export function fixturePath(name: McpFixture): string {
  return fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));
}

/**
 * 一条 stdio 服务器的配置（`mcp.json` 里那一格）。
 *
 * 命令用 `process.execPath`（跑用例的那个 node），参数是夹具。`tag` 只服务一件事：用例要把这一台
 * 子进程**杀掉**，得先找得到它 —— 几条用例之间命令行长得一模一样，多带一个独一无二的参数，
 * `pgrep -f` 才分得清哪一条是自己的。夹具不读多余的 argv。
 */
export function stdioServer(
  name: McpFixture,
  tag: string,
): {
  readonly command: string;
  readonly args: readonly string[];
} {
  return { command: process.execPath, args: [fixturePath(name), `--tag=${tag}`] };
}

/**
 * 一份数据根：所有落点都在 `<root>/data/v2/` 下（`pathsFor` 是唯一出处，用例不自己拼），
 * `homeDir` 另起（不去碰真的用户主目录）。
 */
export function pathsUnder(root: string): Paths {
  return { ...pathsFor(join(root, "data")), homeDir: join(root, "home") };
}

/** 一个临时目录：用例各用各的，`afterEach` 里删掉 */
export async function tempDir(prefix = "agents-mcp-"): Promise<string> {
  return await mkdtemp(join(tmpdir(), prefix));
}

export interface McpTestbed {
  readonly root: string;
  /** 这一段会话干活的目录：项目那三层 `mcp.json` 都拼在它下面 */
  readonly cwd: string;
  readonly paths: Paths;
  readonly app: App;
  /** `mcp` 那一模块的服务（`app.mcp`）：清单与连接表都在它身上，用例逐格看的就是这两件 */
  readonly mcp: Mcp;
  /** 收干净：先断连接（子进程跟着走），再删这一份临时目录 */
  dispose(): Promise<void>;
}

/**
 * 用例自己那一份出厂清单（`AppDeps.seed`）：五个台面共用，一行产品占位也不带。
 *
 * 用例不该依赖产品那份（`packages/sdk/src/factory` 那几百行是给装配方交的默认实现）：它一变，用例就
 * 跟着红或绿，而用例判的不是「这一版出厂带哪几条模型」。所以这里自己写一份最小的：一条端点、一条模型、
 * 一条主定义、一条子代理定义、一份空 `mcp.json`。
 *
 * 两格故意与旧行为一致：中断策略写 `keep` / `fill`（`Config.interruptStrategies` 缺格时回落的就是
 * 这一份，内核缺省是 `drop` / `fill`，与出厂值不是一回事），工具输出上限写 `32_768`（与
 * `Config.ts` 那个缺省同一个数）。
 */
export function testSeed(): FactoryDocuments {
  return {
    config: {
      // 端点指着一个没人听的地址：这几份用例不发请求
      endpoints: [
        {
          id: "test-endpoint",
          name: "Test endpoint",
          apiKey: "",
          baseUrl: "http://127.0.0.1:1/v1",
          description: "Test endpoint (nothing listens here)",
        },
      ],
      models: [
        {
          id: "test-model",
          name: "Test model",
          endpointId: "test-endpoint",
          modelName: "test-model",
          family: "chat-completions",
        },
      ],
      imageModels: [],
      defaultImageModel: "",
      defaultAgent: "default",
      defaultMigrationModel: "test-model",
      autoTitle: true,
      autoRefreshTools: "inner-loop-start",
      maxToolOutput: 32_768,
      abortedMessageStrategy: "keep",
      abortedToolRoundStrategy: "fill",
      language: "en",
    },
    agent: {
      id: "default",
      name: "Test assistant",
      description: "The assistant the tests boot a data root with.",
      tokenThresholds: { handoff: 400_000, guard: 800_000 },
      messages: [{ role: "system", content: "You are a testbed assistant." }],
      custom: false,
      permissions: {
        tools: { allow: ["*"] },
        skills: { allow: ["*"] },
        mcps: { allow: ["*"] },
        subagents: { allow: ["*"] },
      },
    },
    subAgent: {
      id: "sub-agent-default",
      name: "Test sub agent",
      description: "The sub-agent the tests boot a data root with.",
      tokenThresholds: { handoff: 400_000, guard: 800_000 },
      messages: [{ role: "system", content: "You are a testbed sub-agent." }],
      permissions: {
        tools: { allow: ["*"] },
        skills: { allow: ["*"] },
        mcps: { allow: ["*"] },
        subagents: { deny: ["*"] },
      },
      function: {
        name: "sub_agent_default",
        description: "Test sub-agent.",
        parameters: {
          type: "object",
          properties: { task: { type: "string" } },
          required: ["task"],
        },
      },
    },
    mcp: { mcpServers: {} },
  };
}

/**
 * 一份台面：临时数据根 + 一个真装配起来的 `App`。
 *
 * `App` 用内存库与内存字节：这一域不碰历史也不碰素材字节，落一份真 sqlite 只会让每个用例多几十毫秒。
 * 配置读写口给一份空文档（`McpToolDeps` 只在输出保护那一条上读 `config.maxToolOutput`，它有出厂值）。
 *
 * 不调 `App.start()`：那一步会播种数据根、读配置、读定义；这一域要的只是「根造好了、连接表与配置面
 * 都在手上」，播种那几件事由它们自己的用例盯着。
 */
export async function testbed(prefix?: string): Promise<McpTestbed> {
  const root = await tempDir(prefix);
  const cwd = join(root, "project");
  await mkdir(cwd, { recursive: true });
  const paths = pathsUnder(root);
  const app = new App({
    store: new MemoryStore(),
    blobs: new MemoryBlobs(),
    config: { read: async () => ({ version: 2 }), write: async () => {} },
    paths,
    seed: testSeed(),
    // 用例台面要能起服务（`server-client`、`app/Plugin` 那两条用例真的绑一个端口）：交的是产品那一份
    serve: wsServe(),
  });
  // 用例台面本身就是一台宿主：清单与 `packages/host` 那一份同一组、同一序（`App` 一个插件都不装）。
  // 少了哪一颗，对应的用例就读不到那一份能力 —— 这正是「不装就没有」在用例里的样子。
  // `mcp` 那一颗同时挂服务（`app.mcp`）与它那一条来源（`§9`：模块自带「能力来源」）。
  for (const plugin of [
    builtinTools,
    userTools,
    skills,
    mcp,
    subAgents,
    peerSessions,
    handoff,
  ]) {
    app.install(plugin);
  }
  return {
    root,
    cwd,
    paths,
    app,
    mcp: Mcp.of(app),
    async dispose() {
      await Mcp.of(app).close();
      await rm(root, { recursive: true, force: true });
    },
  };
}

/** 往一个文件写一份 JSON（目录不在就一起建出来）：配置面的用例要的正是「盘上那一份」 */
export async function writeJson(file: string, value: unknown): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(value, null, 2)}\n`, "utf-8");
}

/** 读回一份文件：写回那几条断言判的是盘上的字节，不是内存里的对象 */
export async function readJson(file: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(file, "utf-8")) as Record<string, unknown>;
}

/** 往某一层的 `mcp.json` 里写这几台（`servers` 就是文件里 `mcpServers` 那一格） */
export async function writeServers(file: string, servers: Record<string, unknown>): Promise<void> {
  await writeJson(file, { mcpServers: servers });
}

/**
 * 命令行里带这个 `tag` 的那几台子进程。`pgrep -f` 认的是完整命令行；一条都没有时它退出码是 1，
 * 这里折成空数组 —— 「没有」是正常答案，不是失败。
 */
export function pidsOf(tag: string): number[] {
  const listed = spawnSync("pgrep", ["-f", tag], { encoding: "utf-8" });
  // `pgrep` 不在（没有 procps）时当场说清：否则这条用例会等满 10 秒再说「没等到子进程」，
  // 而真正的原因在这台机器上根本没有能按命令行找进程的工具
  if (listed.error !== undefined) {
    throw new Error(`这一格要 \`pgrep\` 才找得到那台子进程：${String(listed.error)}`);
  }
  // 一条都没有时它退出码是 1：「没有」是正常答案，不是失败
  if (listed.status !== 0 || typeof listed.stdout !== "string") return [];
  return listed.stdout
    .split("\n")
    .map((line) => Number(line.trim()))
    .filter((pid) => Number.isInteger(pid) && pid > 0);
}

/**
 * 用例台面的那一格钟：读此刻（`now`）与「等一会儿」（`wait`）是同一件东西的两面。
 *
 * 为什么不是一格 `() => number`：{@link until} 是「读钟 → 到点就抛 → 否则等一会儿」的环，那两半要是
 * 从两处来，「往里面塞一格不动的钟」就真会死循环 —— deadline 永远不走，用例卡在那儿，报的却是什么都没
 * 发生。绑在一个对象上，`wait` 走多久 `now` 就跟着走多久；换成假的那一格，推时间的是它自己的 `wait`，
 * 不可能只推一半。
 *
 * 交给 `hostClient` / `hostLink` 的是 `clock.now`（那一层要的就是 `() => number`）：它只在断线那一刻读
 * 一次，不参与等待，所以给那一处一格固定值不会把谁挂住。
 */
export interface BedClock {
  /** 读此刻（毫秒） */
  readonly now: () => number;
  /** 等一会儿：{@link until} 的每一转都走它 */
  wait(ms: number): Promise<void>;
}

/** 台面缺省那一格：真时间。不注入的用例走的就是它（与这一笔之前逐格相同） */
export const bedClock: BedClock = {
  now: () => Date.now(),
  wait: async (ms) => {
    await new Promise((done) => setTimeout(done, ms));
  },
};

/**
 * 等到这一格成立。到点还没成立就抛一句说清「等的是什么」——载荷是一条还在路上的事实（子进程退出、
 * 断线回调落到表上），不能靠一次 `expect` 的时序碰运气，也不能静默地放过。
 *
 * deadline 与每一转的等待都从 {@link BedClock} 那一格取（缺省真时间）：
 * `bedClock` 交的是整体，只要递进来的是一个 `BedClock`，时间就是它自己在走的 —— 见那一格的注释。
 */
export async function until(
  check: () => boolean,
  what: string,
  timeoutMs = 10_000,
  clock: BedClock = bedClock,
): Promise<void> {
  const deadline = clock.now() + timeoutMs;
  for (;;) {
    if (check()) return;
    if (clock.now() > deadline) throw new Error(`等了 ${timeoutMs}ms 还没有：${what}`);
    await clock.wait(20);
  }
}

/**
 * 把这一台子进程真的杀掉（`SIGKILL`，不给它自己收尾的机会）：「服务器自己没了」那条路的起点。
 *
 * 先等它起来：连接刚建立时进程已经在了（建连要等它握手），但 pid 落到 `pgrep` 眼里是下一拍的事。
 */
export async function killServer(tag: string): Promise<void> {
  await until(() => pidsOf(tag).length > 0, `子进程「${tag}」起来`);
  for (const pid of pidsOf(tag)) process.kill(pid, "SIGKILL");
  await until(() => pidsOf(tag).length === 0, `子进程「${tag}」被收掉`);
}

/**
 * 一份工具上下文。
 *
 * 工具读的只有四格：`cwd`、`signal`、`sessionId`、`agent.model.declaration`（媒体那一支）。这五个
 * 文件都不跑内核，造不起一段真 agent（那要模型、队列、钩子），所以这里给一份只有这几格的替身 ——
 * 它不进过网络，也不替 MCP 协议说话：被测的那一段拿它当只读上下文用。
 */
export function toolContext(options: {
  readonly cwd: string;
  readonly sessionId?: string;
  readonly signal?: AbortSignal;
}): ToolCallContext {
  return {
    cwd: options.cwd,
    sessionId: options.sessionId,
    signal: options.signal ?? new AbortController().signal,
  } as unknown as ToolCallContext;
}

/**
 * 把一份「三份实体写在 `config.json` 里」的台面文档装进库里（第二期 2a 之后那三样住在 `Store` 的三组：
 * `TRD.md` §18.6）。
 *
 * 用例台面写的那几条就是「用户自建」的那几条；出厂那几条不在台面里（它们在注入的 `testSeed`）。
 * 2a 之前它们住在 `config.json` 的三个数组里，宿主的清单读的就是那一份；2a 之后清单是这一份加出厂。
 * 每份台面只改数据位置：把 `seedCatalog(app, X_CONFIG)` 摆在 `new App(...)` 之后那一行就行。
 */
export function seedCatalog(app: App, document: Record<string, unknown>): void {
  const rowsOf = (value: unknown): record[] =>
    Array.isArray(value) ? (value as record[]) : [];
  for (const row of rowsOf(document.endpoints)) app.store.endpoints.put(row);
  for (const row of rowsOf(document.models)) app.store.models.put(row);
  for (const row of rowsOf(document.imageModels)) app.store.imageModels.put(row);
}

type record = { readonly id: string; readonly [key: string]: unknown };
