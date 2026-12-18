/**
 * ACP 的一条真回合（真 `packages/host/dist/cli.js acp` 子进程 ＋ 真 App ＋ 假模型 `@ai-zen/fake-llm`
 * ＋ 临时数据根 ＋ 真素材域；客户端这一侧走 `@agentclientprotocol/sdk/experimental/v2` 的 client 绑定）。
 *
 * 这一串在它之前只在一个**假宿主**上证过（`src/acp/forward.test.ts` 的 `fakeHost`）：折得对不对是那边
 * 判的，而「真 App 吐出来的帧、真素材域的字节、真子进程的 stdio」在这之前一条都没跑过。三条：
 *
 * 1. 一轮带工具调用的回合：`tool_call_update` 走 `pending` → `in_progress` → `completed`（终态那片带
 *    `content`），收尾的 `state_update` 是 `idle` ＋ `end_turn`，正文逐字相等；消息那几片排在工具调用
 *    那几片之前（T3 定的次序）。
 * 2. 图片一个来回：`session/prompt` 里带一张图 → 客户端真的收到同一份字节的 `ImageContent`（`data`
 *    逐字符相等、`mimeType` 对、`_meta.assetId` 在）—— 一头 `asset.upload`、一头 `asset.get`。
 * 3. 一次 resume 重放：`replayFrom: { type: "start" }` → 重放若干片、**恰好一片** `replay_complete`、
 *    答复在它之后；历史里那条已收尾的工具调用重放出来**终态带正文**。
 *
 * 台面照 `test/e2e-relay.test.ts` 那一套（`startFakeLlm`、临时数据根、`seedModel` 那四步、spawn
 * `dist/cli.js`、`waitUntil`、`cleanEnv`、收尾只杀自己起的）：只绑回环端口、只写临时数据根。
 * 前置：`pnpm build-sdk && pnpm build-host`（根 `pnpm test` 的 build 链会先做）。
 *
 * 播种走的是 ws 那一条出口（要连上去调 `models.*` 与 `settings.set` 那几条），而三条用例本身走的是
 * ACP 那一条 —— `acp` 子进程自己就是一台 App，不发 ws 请求。因为两条出口各自是一台 App，播种那一台
 * 在三条用例开始前就被收掉了：这三条要验的是 ACP，不应该顺带押上「两台 App 写同一份库」。
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";

import {
  client,
  methods,
  ndJsonStream,
  PROTOCOL_VERSION,
  type AnyMessage,
  type ClientConnection,
  type ClientContext,
  type Stream,
} from "@agentclientprotocol/sdk/experimental/v2";
import { startFakeLlm, type FakeLlm } from "@ai-zen/fake-llm";
import { afterEach, describe, expect, it } from "vitest";

import { pathsFor } from "../src/host/paths.js";
import { connectHostApi } from "../src/server-client/index.js";

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REPO_ROOT = resolve(PACKAGE_ROOT, "..", "..");
const HOST_CLI = resolve(REPO_ROOT, "packages/host/dist/cli.js");

/** 假模型最后那一句正文：对着它断言「逐字相等」 */
const FINAL_REPLY = "真机那一轮的最终答复";
/** 一条回合 ＋ 一次重放的上界：真宿主起、装配、真素材域、子进程 stdio，给足 */
const TURN_TIMEOUT_MS = 60_000;

/** 一张几字节的假 PNG（只要它是合法的 base64 与一个说得出的 mime） */
const PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** 等到某一格成立：失败时把帧数与最后几片带上（卡在哪一步看得出来） */
async function until(
  check: () => boolean,
  what: string,
  frames: readonly Frame[],
  timeoutMs = TURN_TIMEOUT_MS,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (check()) return;
    if (Date.now() >= deadline) {
      throw new Error(
        `timed out waiting for ${what} after ${timeoutMs}ms: got ${frames.length} frames, last ones:\n` +
          JSON.stringify(frames.slice(-6), null, 1),
      );
    }
    await sleep(25);
  }
}

function cleanEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const name of [
    "AI_ZEN_DIR",
    "AI_ZEN_SERVER_URL",
    "AI_ZEN_SERVER_TOKEN",
    "FAKE_LLM_URL",
    "FAKE_LLM_KEY",
  ]) {
    delete env[name];
  }
  return env;
}

interface Running {
  readonly child: ChildProcess;
  output(): string;
  waitFor(pattern: RegExp, timeoutMs?: number): Promise<RegExpExecArray>;
  /** 收掉这个子进程；`signal` 缺省是 `SIGKILL`（要它走自己的收尾就交 `SIGTERM`） */
  stop(signal?: NodeJS.Signals): Promise<void>;
}

/**
 * 一条开着收输出（stdout + stderr 合一）的子进程：`waitFor` 按整份输出找那一行，进程先走就走失败。
 *
 * `below` 那一档是给 `acp` 子进程的：它的 stdout 是 **ACP 的帧**（SDK 那条流要独占它），这里就不
 * 去接 `data` —— 接了就把它变成流动模式，`Readable.toWeb` 那一头一片也拿不到，`initialize` 永远
 * 等不到答复。stderr 照旧收（日志归日志）。
 */
function run(
  command: string,
  args: readonly string[],
  options: { cwd: string; acp?: boolean },
): Running {
  const stdio: ("ignore" | "pipe")[] =
    options.acp === true ? ["pipe", "pipe", "pipe"] : ["ignore", "pipe", "pipe"];
  const child = spawn(command, [...args], {
    cwd: options.cwd,
    env: cleanEnv(),
    stdio,
  });
  let text = "";
  let exit: number | null | undefined;
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (chunk: string) => {
    text += chunk;
  });
  if (options.acp !== true) {
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      text += chunk;
    });
  }
  child.once("exit", (code) => {
    exit = code;
  });

  return {
    child,
    output: () => text,
    async waitFor(pattern: RegExp, timeoutMs = 20_000): Promise<RegExpExecArray> {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const found = pattern.exec(text);
        if (found !== null) return found;
        if (exit !== undefined) {
          throw new Error(
            `process exited with ${String(exit)} before ${String(pattern)}:\n${text}`,
          );
        }
        if (Date.now() >= deadline) {
          throw new Error(`timed out waiting for ${String(pattern)}:\n${text}`);
        }
        await sleep(25);
      }
    },
    /**
     * 收掉这一个子进程。`signal` 缺省是 `SIGKILL`（用例失败时不必等它自己收尾）；想让它走自己的收尾
     * 就交 `SIGTERM` —— 那样发现文件会被清掉、WAL 会合回主库，下一个开同一份库的进程因此拿到一份干净的库。
     */
    async stop(signal: NodeJS.Signals = "SIGKILL"): Promise<void> {
      if (exit !== undefined) return;
      child.kill(signal);
      await new Promise<void>((resolve) => {
        child.once("exit", () => resolve());
      });
    },
  };
}

/**
 * 端点与默认模型建进库（宿主的模型是库里的实体，不是文件里那一份）：照 `test/e2e-relay.test.ts` 那四步。
 * 自动起名要单独发一次请求，那会打乱「这一轮答了几次」的读数，这里关掉。
 */
async function seedModel(
  api: Awaited<ReturnType<typeof connectHostApi>>["api"],
  baseUrl: string,
): Promise<void> {
  await api["models.endpoints.create"].mutate({
    endpoint: {
      id: "acp-endpoint",
      name: "ACP fake endpoint",
      apiKey: "acp",
      baseUrl,
      description: "The fake endpoint of this run",
    },
  });
  await api["models.text.create"].mutate({
    model: {
      id: "acp-model",
      name: "ACP fake model",
      endpointId: "acp-endpoint",
      modelName: "fake-model",
      family: "chat-completions",
      vision: false,
    },
  });
  await api["settings.set"].mutate({ key: "defaultModel", value: "acp-model" });
  await api["settings.set"].mutate({ key: "autoTitle", value: false });
}

/**
 * 把那一份新建的模型接进宿主此刻手里那份配置：`models.text.create` 写的是库，而 `app.config`
 * 是启动那一啜读进来的（`App.ts:518`）—— 中间那一步是 `workspace.reload`（`workspace/reload.ts:205`
 * 的 `config.reload()`）。不跑这一句，`session/new` 的模型解析会报「配置里没有 id 为「acp-model」的模型」
 *（`models.text.list` 读的是库，所以那一边看着已经有它，两件事很易看漏）。
 */
async function reloadModels(
  api: Awaited<ReturnType<typeof connectHostApi>>["api"],
  projectDir: string,
): Promise<void> {
  const { workspace } = await api["workspace.ensure"].mutate({ cwd: projectDir });
  await api["workspace.reload"].mutate({ workspaceId: workspace.id });
}

/** 片上那一条更新（`params.update`） */
interface Frame {
  readonly sessionId: string;
  readonly update: Record<string, unknown>;
}

/**
 * 还开着的那几套现场。用例自己那个 `finally` 先收（正常那一路）；
 * 卡住而被超时掐掉的那一路由下面的 `afterEach` 兜：不兜的话那两个子进程（宿主与 acp）与临时
 * 数据根就留在机器上，而下一次跑又起新的一批。
 */
const open: Stack[] = [];

afterEach(async () => {
  for (const stack of open.splice(0)) await stack.close();
});

interface Stack {
  readonly dataRoot: string;
  readonly projectDir: string;
  readonly fake: FakeLlm;
  readonly acp: Running;
  /** 这一条连接上收到的每一片 `session/update`，按到的先后 */
  readonly frames: Frame[];
  /** 这一条 ACP 连接：`request(...)` 走它 */
  readonly agent: ClientContext;
  close(): Promise<void>;
}

/**
 * 把这一份数据根上那一台 App 收掉（`agents-host stop` → `host.shutdown`），并等它真的走完：
 * 发现文件与 `app.lock` 都没了才交回 —— 不等就删数据根，它那一边可能还在收尾。
 */
async function stopApp(dataRoot: string): Promise<void> {
  spawnSync(process.execPath, [HOST_CLI, "stop", "--ai-zen-dir", dataRoot], {
    cwd: REPO_ROOT,
    env: cleanEnv(),
    encoding: "utf8",
  });
  const paths = pathsFor(dataRoot);
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (!existsSync(paths.hostFile) && !existsSync(paths.appLockFile)) return;
    await sleep(25);
  }
  throw new Error(`timed out waiting for the app of ${dataRoot} to go away`);
}

/** 一条 ACP 连接的另一头：把子进程的 stdout/stdin 折成 SDK 那条 `Stream` */
function stdioStream(acp: ChildProcess): Stream {
  const stdin = acp.stdin;
  const stdout = acp.stdout;
  if (stdin === null || stdout === null) {
    throw new Error("acp 子进程的 stdio 没有接上（spawn 那一格得是 pipe）");
  }
  return ndJsonStream(
    new WritableStream<Uint8Array>({
      write(chunk): Promise<void> {
        return new Promise<void>((flushed) => {
          stdin.write(chunk, () => flushed());
        });
      },
    }),
    Readable.toWeb(stdout) as ReadableStream<Uint8Array>,
  );
}

/**
 * 起一套现场：假模型 → 临时数据根 → `agents-host serve` 把那一台 App 拉起来并播种模型 → 真 `acp`
 * 子进程接上去 → 客户端打完 `initialize`。
 *
 * 这一套里只有**一台 App**（一份数据根上只台）：`serve` 是启动器（拉起 App、报一句就退），`acp` 也是
 * 启动器（撞上已开的那台 App，把自己那根 stdio 接到它的一道口子上，`acp.attach` / `acp.frame`）——
 * 播种走的是同一台 App 的 ws 那一边，三条用例本身走的是它上面那几条 ACP 连接。
 *
 * 那一台 App 直到 `Stack.close()` 才收（`agents-host stop`）：它不随启动器退场，也不随 `acp` 进程被杀。
 */
async function startStack(script: Parameters<typeof startFakeLlm>[0]["script"]): Promise<Stack> {
  const dataRoot = await mkdtemp(join(tmpdir(), "aiz-acp-"));
  const projectDir = join(dataRoot, "proj");
  await mkdir(projectDir, { recursive: true });
  // 工具要看的那一份文件：`inspect_file` 指的就是它
  const probe = join(projectDir, "probe.txt");
  await writeFile(probe, "第一行\n第二行\n", "utf-8");

  const fake = await startFakeLlm({ verify: false, script });
  const paths = pathsFor(dataRoot);

  const host = run(process.execPath, [HOST_CLI, "serve", "--ai-zen-dir", dataRoot, "--port", "0"], {
    cwd: REPO_ROOT,
  });
  await host.waitFor(/serving at ws:\/\//);
  const discovered = JSON.parse(await readFile(paths.hostFile, "utf-8")) as { url: string };
  const token = (await readFile(paths.tokenFile, "utf-8")).trim();
  const seeding = await connectHostApi(discovered.url, { token });
  try {
    await seedModel(seeding.api, fake.baseUrl);
    await reloadModels(seeding.api, projectDir);
  } finally {
    await seeding.close();
  }

  // `acp` 这一支不造 App：它把自己那根 stdio 接到上面那台 App 的一道口子上（`acp.attach` / `acp.frame`）
  const acp = run(process.execPath, [HOST_CLI, "acp", "--ai-zen-dir", dataRoot], {
    cwd: REPO_ROOT,
    acp: true,
  });

  const frames: Frame[] = [];
  const app = client({ name: "acp-e2e-client" }).onNotification(
    methods.client.session.update,
    ({ params }) => {
      frames.push(params as unknown as Frame);
    },
  );
  const connection: ClientConnection = app.connect(stdioStream(acp.child));
  const agent = connection.agent;
  await agent.request(methods.agent.initialize, {
    protocolVersion: PROTOCOL_VERSION,
    info: { name: "acp-e2e-client", version: "0.0.0" },
  });

  let closed = false;
  const stack: Stack = {
    dataRoot,
    projectDir,
    fake,
    acp,
    frames,
    agent,
    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      const at = open.indexOf(stack);
      if (at >= 0) open.splice(at, 1);
      connection.close();
      await acp.stop();
      // 那一台 App 不随启动器走：收它走它自己的路（`stop` → `host.shutdown`），等它清完再删数据根
      await stopApp(dataRoot);
      await fake.close();
      await rm(dataRoot, { recursive: true, force: true });
    },
  };
  open.push(stack);
  return stack;
}

/** 这一条连接上叫这个名字的片（按到的先后） */
function updatesNamed(frames: readonly Frame[], name: string): Record<string, unknown>[] {
  return frames.map((one) => one.update).filter((one) => one["sessionUpdate"] === name);
}

/** 一片正文块（`content` 那一格）里的图：`ImageContent` 那一种 */
function imagesIn(content: unknown): Record<string, unknown>[] {
  if (!Array.isArray(content)) return [];
  return content.filter(
    (block): block is Record<string, unknown> =>
      typeof block === "object" && block !== null && (block as { type?: unknown }).type === "image",
  );
}

/** 一片 `agent_message` 的正文块拼成一串（文字块；其他块不算） */
function textOfBlocks(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter(
      (block): block is { type: string; text?: string } =>
        typeof block === "object" &&
        block !== null &&
        (block as { type?: unknown }).type === "text",
    )
    .map((block) => block.text ?? "")
    .join("");
}

/** 那几次工具调用的名字（这个回合里只有一个） */
function toolNames(frames: readonly Frame[]): string[] {
  return updatesNamed(frames, "tool_call_update").map((one) => String(one["name"] ?? ""));
}

/** 工具调用那几片（这一回合里只有一个调用，这一个数组就是它的全部） */
function toolCalls(frames: readonly Frame[]): Record<string, unknown>[] {
  return updatesNamed(frames, "tool_call_update");
}

describe("ACP 真机（真宿主 ＋ 假模型 ＋ 真 stdio）", () => {
  it("一轮带工具调用的回合：pending → in_progress → completed（带正文），收尾 idle ＋ end_turn，正文逐字相等", async () => {
    const script = [
      {
        role: "assistant" as const,
        toolCalls: [
          {
            id: "call_acp_1",
            name: "inspect_file",
            arguments: { path: "probe.txt", withColCountMap: false },
          },
        ],
      },
      {
        role: "assistant" as const,
        content: FINAL_REPLY,
        usage: { inputTokens: 12, outputTokens: 5 },
      },
    ];
    const stack = await startStack([
      ...script,
      ...Array.from({ length: 8 }, () => ({ role: "assistant" as const, content: FINAL_REPLY })),
    ]);
    try {
      // 1) `initialize` 的答复里那几格能力
      const initialized = await stack.agent.initialized;
      expect(initialized.response.capabilities?.session).toMatchObject({
        prompt: { image: {} },
        delete: {},
        title: {},
        systemPrompt: {},
      });

      // 2) `session/new` 的答复里有 configOptions（模型与思考档两个下拉）
      const created = await stack.agent.request(methods.agent.session.new, {
        cwd: stack.projectDir,
        mcpServers: [],
      });
      const configIds = (created.configOptions ?? []).map((one) => one.configId);
      expect(configIds).toEqual(["model", "thinking"]);
      expect((created.configOptions ?? [])[0]).toMatchObject({ currentValue: "acp-model" });

      // 3) 投一句：这一轮先派一个工具、拿到结果之后再说最后那一句
      await stack.agent.request(methods.agent.session.prompt, {
        sessionId: created.sessionId,
        prompt: [{ type: "text", text: "看一眼那份文件" }],
      });

      await until(
        () =>
          updatesNamed(stack.frames, "state_update").some(
            (one) => one["state"] === "idle" && one["stopReason"] === "end_turn",
          ) &&
          updatesNamed(stack.frames, "agent_message").some((one) =>
            JSON.stringify(one).includes(FINAL_REPLY),
          ),
        "这一轮收尾（idle ＋ end_turn）",
        stack.frames,
      );

      // 工具的调用：`pending`（assistant 那一条上的 `tool_calls`）→ `in_progress`（工具消息建出来）
      // → `completed`（收尾那一档，带正文）
      const calls = toolCalls(stack.frames);
      expect(calls.map((one) => one["status"])).toEqual(["pending", "in_progress", "completed"]);
      expect(calls[0]).toMatchObject({ toolCallId: "call_acp_1", name: "inspect_file" });
      // 终态那一档带 `content`：里面是工具真的交回的那份结构（`inspect_file` 报的是行数）
      const content = calls[2]!["content"] as {
        type: string;
        content: { type: string; text?: string };
      }[];
      expect(content.length).toBeGreaterThan(0);
      expect(content[0]).toMatchObject({ type: "content" });
      expect(JSON.stringify(content)).toContain("lines");

      // 次序（T3 定的）：消息那一片排在那一次调用那几片之前。那一帧就是带 `tool_calls` 的 assistant
      // 整消息 —— 它折出来的 ACP 正文是空的（参数不是正文），调用本身走下面那几片
      const at = (pick: (one: Frame) => boolean): number => stack.frames.findIndex(pick);
      const messageAt = at(
        (one) =>
          one.update["sessionUpdate"] === "agent_message" &&
          Array.isArray(one.update["content"]) &&
          (one.update["content"] as unknown[]).length === 0,
      );
      const pendingAt = at(
        (one) =>
          one.update["sessionUpdate"] === "tool_call_update" && one.update["status"] === "pending",
      );
      expect(messageAt).toBeGreaterThan(-1);
      expect(pendingAt).toBeGreaterThan(-1);
      expect(messageAt).toBeLessThan(pendingAt);

      // 最后一片 `state_update`：idle ＋ end_turn
      const states = updatesNamed(stack.frames, "state_update");
      expect(states.at(-1)).toMatchObject({ state: "idle", stopReason: "end_turn" });

      // 正文那句逐字相等（一片 `agent_message` 的正文块拼起来的文字块）
      const messages = updatesNamed(stack.frames, "agent_message");
      const said = messages.map((one) => textOfBlocks(one["content"])).filter((one) => one !== "");
      expect(said).toContain(FINAL_REPLY);
      // 那个工具的名字确实上了线（不是一条认不出的调用）
      expect(toolNames(stack.frames)).toContain("inspect_file");
    } finally {
      await stack.close();
    }
  }, 90_000);

  it("图片一个来回：入站落成素材、出站按素材 id 现取同一份字节的 ImageContent", async () => {
    const stack = await startStack(
      Array.from({ length: 8 }, () => ({ role: "assistant" as const, content: FINAL_REPLY })),
    );
    try {
      const created = await stack.agent.request(methods.agent.session.new, {
        cwd: stack.projectDir,
        mcpServers: [],
      });
      await stack.agent.request(methods.agent.session.prompt, {
        sessionId: created.sessionId,
        prompt: [
          { type: "text", text: "这张图你收到没有" },
          { type: "image", data: PNG_BASE64, mimeType: "image/png" },
        ],
      });

      await until(
        () =>
          updatesNamed(stack.frames, "user_message").some(
            (one) => imagesIn(one["content"]).length > 0,
          ),
        "那一条带图的 user_message",
        stack.frames,
      );

      const users = updatesNamed(stack.frames, "user_message");
      const image = imagesIn(users[0]!["content"])[0]!;
      // 字节逐字符相等（入站 `asset.upload` 存下去什么，出站 `asset.get` 就取回什么）
      expect(image["data"]).toBe(PNG_BASE64);
      expect(image["mimeType"]).toBe("image/png");
      // 素材那一格还在：对端拿到字节之后认得出这是哪一份素材
      const assetId = (image["_meta"] as { assetId?: unknown } | undefined)?.assetId;
      expect(typeof assetId).toBe("string");
      expect(assetId).not.toBe("");
    } finally {
      await stack.close();
    }
  }, 90_000);

  it("resume 重放：重放若干片、恰好一片 replay_complete、答复在它之后，历史里那条调用终态带正文", async () => {
    const stack = await startStack([
      {
        role: "assistant" as const,
        toolCalls: [
          {
            id: "call_acp_1",
            name: "inspect_file",
            arguments: { path: "probe.txt", withColCountMap: false },
          },
        ],
      },
      {
        role: "assistant" as const,
        content: FINAL_REPLY,
        usage: { inputTokens: 12, outputTokens: 5 },
      },
      ...Array.from({ length: 8 }, () => ({ role: "assistant" as const, content: FINAL_REPLY })),
    ]);
    try {
      const created = await stack.agent.request(methods.agent.session.new, {
        cwd: stack.projectDir,
        mcpServers: [],
      });
      await stack.agent.request(methods.agent.session.prompt, {
        sessionId: created.sessionId,
        prompt: [{ type: "text", text: "看一眼那份文件" }],
      });
      await until(
        () =>
          updatesNamed(stack.frames, "state_update").some(
            (one) => one["state"] === "idle" && one["stopReason"] === "end_turn",
          ),
        "这一轮收尾",
        stack.frames,
      );

      const before = stack.frames.length;
      const resumed = await stack.agent.request(methods.agent.session.resume, {
        sessionId: created.sessionId,
        cwd: stack.projectDir,
        replayFrom: { type: "start" },
      });
      // 答复到手的这一刻，重放的片已经在手上了（答复排在 `replay_complete` 之后）
      const replayed = stack.frames.slice(before);
      expect(resumed.configOptions?.map((one) => one.configId)).toEqual(["model", "thinking"]);

      const completes = updatesNamed(replayed, "replay_complete");
      expect(completes).toHaveLength(1);
      // 末尾恰好一片：`replay_complete` 就是重放那一段的最后一片
      expect(replayed.at(-1)?.update["sessionUpdate"]).toBe("replay_complete");

      // 历史里那条已收尾的调用重放出来：两片（那条消息上的 `tool_calls` 与那条工具消息），
      // 没有中间的 `in_progress`（那不是历史里的状态，是实时那一路由「派出来了」折的），
      // 而收尾那一档带正文（T6 那两条后果的真题）
      const calls = toolCalls(replayed);
      expect(calls.map((one) => one["status"])).toEqual(["pending", "completed"]);
      const terminal = calls.at(-1)!;
      expect(Array.isArray(terminal["content"])).toBe(true);
      expect((terminal["content"] as unknown[]).length).toBeGreaterThan(0);

      // 重放出来的正文里也有一开始那一句（历史一条不少）
      expect(
        updatesNamed(replayed, "agent_message").some((one) =>
          JSON.stringify(one).includes(FINAL_REPLY),
        ),
      ).toBe(true);
    } finally {
      await stack.close();
    }
  }, 90_000);
});
