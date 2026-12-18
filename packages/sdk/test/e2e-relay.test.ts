/**
 * 经中转的两条端到端用例（真中转 ＋ 真宿主 ＋ 真 `connectHostApi`，假模型 `@ai-zen/fake-llm`）：
 *
 * 1. 一轮对话经中转：宿主带 `--relay` 连到一台真的中转上，客户端按 `wss://<relay>/h/<hostId>` 那一格
 *    （用例里是回环的 `ws://`）连上去、跑完一轮问答 —— 顺带钉住中转在客户端连上那一拍会先 `pause`
 *    到宿主 `/a` 配对（不然客户端第一帧 `connectionParams` 丢了，第一次调用就会是 `auth/unauthorized`）；
 * 2. 一次断线重连：中转被杀再起，宿主自己把控制连接接回来（同一个 pid，没有人工重启），客户端判过一次
 *    `connection_lost` 之后，同一条会话接着再跑一轮。
 *
 * 前置：`packages/relay/dist/cli.js` 与 `packages/host/dist/cli.js` 要已经 build 过（根 `pnpm test` 会先 build
 * 这三包，见根 `package.json` 的 `test`）。数据根用临时目录，收尾全删；只杀自己 spawn 的那两个子进程。
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { startFakeLlm, type FakeLlm } from "@ai-zen/fake-llm";
import { describe, expect, it } from "vitest";

import { pathsFor } from "../src/host/paths.js";
import { isProcessAlive } from "../src/server/HostFile.js";
import { connectHostApi } from "../src/server-client/index.js";

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REPO_ROOT = resolve(PACKAGE_ROOT, "..", "..");
const HOST_CLI = resolve(REPO_ROOT, "packages/host/dist/cli.js");
const RELAY_CLI = resolve(REPO_ROOT, "packages/relay/dist/cli.js");

/** 假模型的台词：对着它断言「回话逐字相等」 */
const FAKE_REPLY = "中转那一头的假答复";
/** 预共享密钥（≥32 字符） */
const RELAY_KEY = "relay-e2e-key-0123456789abcdefghijklmnop";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** 等到某一格成立（用例里的「等它自己回来」那种） */
async function waitUntil(predicate: () => boolean, timeoutMs: number, what: string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (predicate()) return;
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${what}`);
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
  stop(): Promise<void>;
}

/** 一条开着收输出（stdout + stderr 合一）的子进程：`waitFor` 按整份输出找那一行，进程先走就走失败 */
function run(command: string, args: readonly string[], cwd: string): Running {
  const child = spawn(command, args, { cwd, env: cleanEnv(), stdio: ["ignore", "pipe", "pipe"] });
  let text = "";
  let exit: number | null | undefined;
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (chunk: string) => {
    text += chunk;
  });
  child.stdout?.setEncoding("utf8");
  child.stdout?.on("data", (chunk: string) => {
    text += chunk;
  });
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
    async stop(): Promise<void> {
      if (exit !== undefined) return;
      child.kill("SIGKILL");
      await new Promise<void>((resolve) => {
        child.once("exit", () => resolve());
      });
    },
  };
}

/** 跑一条要等它结束的命令（`token create`：明文只在 stdout 出现一次） */
function runToExit(
  command: string,
  args: readonly string[],
  cwd: string,
): { code: number | null; stdout: string; stderr: string } {
  const result = spawnSync(command, args, { cwd, env: cleanEnv(), encoding: "utf8" });
  return { code: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

/**
 * 把这一份数据根上那一台 App 收掉（`agents-host stop` → `host.shutdown`），并等它真的走完：
 * 发现文件与 `app.lock` 都没了才交回。那一台不随启动器走（`serve` 报一句就退了），所以收它得另叫一句。
 */
async function stopApp(dataRoot: string): Promise<void> {
  runToExit(process.execPath, [HOST_CLI, "stop", "--ai-zen-dir", dataRoot], REPO_ROOT);
  const paths = pathsFor(dataRoot);
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (!existsSync(paths.hostFile) && !existsSync(paths.appLockFile)) return;
    await sleep(25);
  }
  throw new Error(`timed out waiting for the app of ${dataRoot} to go away`);
}

/**
 * 端点与默认模型建进库（宿主没有「环境变量里那台模型」的兜底：不写这一步第一句话就停在「解析不出模型」）。
 * 照 `scripts/send-smoke.mjs` 的同一串四步。
 */
async function seedModel(
  api: Awaited<ReturnType<typeof connectHostApi>>["api"],
  baseUrl: string,
): Promise<void> {
  await api["models.endpoints.create"].mutate({
    endpoint: {
      id: "relay-endpoint",
      name: "Relay fake endpoint",
      apiKey: "relay",
      baseUrl,
      description: "The fake endpoint of this run",
    },
  });
  await api["models.text.create"].mutate({
    model: {
      id: "relay-model",
      name: "relay-model",
      endpointId: "relay-endpoint",
      modelName: "fake-model",
      family: "chat-completions",
      vision: false,
    },
  });
  await api["settings.set"].mutate({ key: "defaultModel", value: "relay-model" });
  // 自动起名要单独发一次请求，那会打乱「这一句答了几轮」这一组的读数
  await api["settings.set"].mutate({ key: "autoTitle", value: false });
}

/** 一条消息的正文：这一轮只有文本块（与 `scripts/vslice.mjs` 的 `textOf` 同一口径） */
function textOf(message: unknown): string {
  const content = (message as { content?: unknown } | undefined)?.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((block): block is { type: string; text?: string } => {
      return (
        typeof block === "object" && block !== null && (block as { type?: unknown }).type === "text"
      );
    })
    .map((block) => block.text ?? "")
    .join("");
}

interface Frame {
  readonly sessionId: string;
  readonly update: { readonly sessionUpdate: string; readonly message?: unknown };
}

/** 起一套现场：假端点、临时数据根、真中转、真宿主、真令牊、一条按地址连过去的客户端 */
async function startStack() {
  const dataRoot = await mkdtemp(join(tmpdir(), "aiz-relay-"));
  const projectDir = join(dataRoot, "proj");
  await mkdir(projectDir, { recursive: true });

  const fake: FakeLlm = await startFakeLlm({
    verify: false,
    script: Array.from({ length: 16 }, () => ({
      role: "assistant" as const,
      content: FAKE_REPLY,
      usage: { inputTokens: 21, outputTokens: 7 },
    })),
  });

  const paths = pathsFor(dataRoot);
  await mkdir(dirname(paths.relayKeyFile), { recursive: true });
  await writeFile(paths.relayKeyFile, `${RELAY_KEY}\n`, { mode: 0o600 });

  const relay = run(
    process.execPath,
    [RELAY_CLI, "--port", "0", "--key-file", paths.relayKeyFile],
    REPO_ROOT,
  );
  const listening = await relay.waitFor(/listening on ws:\/\/127\.0\.0\.1:(\d+)/);
  const relayPort = Number(listening[1]);

  const host = run(
    process.execPath,
    [
      HOST_CLI,
      "serve",
      "--ai-zen-dir",
      dataRoot,
      "--port",
      "0",
      "--relay",
      `ws://127.0.0.1:${relayPort}`,
    ],
    REPO_ROOT,
  );
  await host.waitFor(/serving at ws:\/\//);
  await relay.waitFor(/host registered hostId=[0-9a-f]+/);

  const hostId = (await readFile(paths.relayIdFile, "utf8")).trim();
  // 令牌走真命令（正路：`agents-host token create --note`，明文只在 stdout 出现一次）
  const minted = runToExit(
    process.execPath,
    [HOST_CLI, "token", "create", "--ai-zen-dir", dataRoot, "--note", "给B"],
    REPO_ROOT,
  );
  expect(minted.code).toBe(0);
  const token = minted.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .find(
      (line) =>
        !line.startsWith("Credential:") &&
        !line.startsWith("Note:") &&
        !line.startsWith("This token") &&
        !line.startsWith("Hand it"),
    );
  expect(token).toBeDefined();

  // 这一份数据根上那一台 App：`serve` 只是启动器（拉起 App、报一句就退），活下来的是它
  const appPid = (JSON.parse(await readFile(paths.hostFile, "utf8")) as { pid: number }).pid;
  const url = `ws://127.0.0.1:${relayPort}/h/${hostId}`;
  return {
    dataRoot,
    projectDir,
    fake,
    paths,
    relay,
    relayPort,
    host,
    hostId,
    appPid,
    token: token as string,
    url,
  };
}

/** 一轮问答：挂一条订阅、投一句、等到假模型那一句回话落进流上 */
async function runOneTurn(
  api: Awaited<ReturnType<typeof connectHostApi>>["api"],
  sessionId: string,
  text: string,
): Promise<Frame[]> {
  const frames: Frame[] = [];
  const stream = await api["session.update"].subscribe({ sessionId }, (frame) => {
    frames.push(frame as Frame);
  });
  await stream.settled;
  await api["session.push"].mutate({ sessionId, content: text });

  const deadline = Date.now() + 15_000;
  for (;;) {
    const hit = frames.some(
      (frame) =>
        frame.update.sessionUpdate === "agent_message" &&
        textOf(frame.update.message) === FAKE_REPLY,
    );
    if (hit) break;
    if (Date.now() >= deadline) {
      throw new Error(`no reply within 15s; frames:\n${JSON.stringify(frames)}`);
    }
    await sleep(25);
  }
  stream.stop();
  return frames;
}

describe("经中转的宿主（真中转 ＋ 真宿主 ＋ 真客户端）", () => {
  it("一轮对话经中转通了：客户端按地址连上去，一句问一句答", async () => {
    const stack = await startStack();
    const client = await connectHostApi(stack.url, { token: stack.token });
    try {
      await seedModel(client.api, stack.fake.baseUrl);
      const { workspace } = await client.api["workspace.ensure"].mutate({ cwd: stack.projectDir });
      await client.api["workspace.reload"].mutate({ workspaceId: workspace.id });
      const { session } = await client.api["session.create"].mutate({ workspaceId: workspace.id });
      await client.api["session.wake"].mutate({ sessionId: session.id });
      const frames = await runOneTurn(client.api, session.id, "经中转说一句");

      // 用户那一句上了流、模型的回话逐字等于剧本那一句
      expect(
        frames.some(
          (frame) =>
            frame.update.sessionUpdate === "user_message" &&
            textOf(frame.update.message) === "经中转说一句",
        ),
      ).toBe(true);
      const history = await client.api["session.history"].query({ sessionId: session.id });
      const assistant = history.messages.filter((message) => message.role === "assistant");
      expect(assistant.map((message) => textOf(message))).toContain(FAKE_REPLY);
      // 宿主是经中转登记的，不是本机直连的那一条
      expect(stack.relay.output()).toContain(`host registered hostId=${stack.hostId}`);
      expect(stack.relay.output()).toContain("client attached hostId=");
    } finally {
      await client.close();
      await stopApp(stack.dataRoot);
      await stack.relay.stop();
      await stack.fake.close();
      await rm(stack.dataRoot, { recursive: true, force: true });
    }
  }, 60_000);

  it("断线重连：中转被杀再起，宿主自己连回来，客户端在 connection_lost 之后接着把同一段会话跑下去", async () => {
    const stack = await startStack();
    // 判死上界压到 0.5 s：这一条要的是「断满上界就判死」这件事，不是真等五秒
    const client = await connectHostApi(stack.url, { token: stack.token, goneAfterMs: 500 });
    const hostPid = stack.appPid;
    let relayAgain: Running | undefined;
    try {
      await seedModel(client.api, stack.fake.baseUrl);
      const { workspace } = await client.api["workspace.ensure"].mutate({ cwd: stack.projectDir });
      await client.api["workspace.reload"].mutate({ workspaceId: workspace.id });
      const { session } = await client.api["session.create"].mutate({ workspaceId: workspace.id });
      await client.api["session.wake"].mutate({ sessionId: session.id });
      await runOneTurn(client.api, session.id, "断线之前那一句");

      // 中转被杀：等客户端判死（goneAfterMs 0.5 s），断线期间的调用就是失败
      await stack.relay.stop();
      await sleep(800);
      let lost: unknown;
      try {
        await client.api["session.history"].query({ sessionId: session.id });
      } catch (cause) {
        lost = cause;
      }
      expect((lost as { code?: string } | undefined)?.code).toBe("connection_lost");

      // 同一个端口再起一台中转：宿主自己重连、自己重新登记
      relayAgain = run(
        process.execPath,
        [RELAY_CLI, "--port", String(stack.relayPort), "--key-file", stack.paths.relayKeyFile],
        REPO_ROOT,
      );
      await relayAgain.waitFor(/listening on ws:\/\//);
      await relayAgain.waitFor(
        new RegExp(`host registered hostId=${stack.hostId} \\S+ replaced=false`),
        20_000,
      );
      // 宿主没被重启过：同一个 pid，那个进程还在
      const stillThere = JSON.parse(await readFile(stack.paths.hostFile, "utf8")) as {
        pid: number;
      };
      expect(stillThere.pid).toBe(hostPid);
      expect(isProcessAlive(hostPid)).toBe(true);

      // 客户端那一条自己重连回来（判死过的那一扇窗口接上之后复位）
      await waitUntil(
        () => !client.connection.gone,
        15_000,
        "the client to reconnect through the relay",
      );

      // 同一条会话接着再跑一轮（客户端自己重连到同一个地址）
      const frames = await runOneTurn(client.api, session.id, "断线之后那一句");
      expect(
        frames.some(
          (frame) =>
            frame.update.sessionUpdate === "agent_message" &&
            textOf(frame.update.message) === FAKE_REPLY,
        ),
      ).toBe(true);
      const history = await client.api["session.history"].query({ sessionId: session.id });
      expect(textOf(history.messages.find((message) => message.role === "user"))).toBe(
        "断线之前那一句",
      );
      expect(
        history.messages
          .filter((message) => message.role === "assistant")
          .map((message) => textOf(message)),
      ).toEqual([FAKE_REPLY, FAKE_REPLY]);
    } finally {
      await client.close();
      await relayAgain?.stop();
      await stopApp(stack.dataRoot);
      await stack.relay.stop();
      await stack.fake.close();
      await rm(stack.dataRoot, { recursive: true, force: true });
    }
  }, 90_000);
});
