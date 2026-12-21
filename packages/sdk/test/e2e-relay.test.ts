import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { startFakeLlm, type FakeLlm } from "@ai-zen/fake-llm";
import { describe, expect, it } from "vitest";

import { pathsFor } from "../src/app/paths.js";
import { isProcessAlive } from "../src/server-client/hostFile.js";
import { connectHostApi } from "../src/server-client/index.js";

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REPO_ROOT = resolve(PACKAGE_ROOT, "..", "..");
const HOST_CLI = resolve(REPO_ROOT, "packages/host/dist/cli.js");
const RELAY_CLI = resolve(REPO_ROOT, "packages/relay/dist/cli.js");

const FAKE_REPLY = "中转那一头的假答复";

const RELAY_KEY = "relay-e2e-key-0123456789abcdefghijklmnop";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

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

function runToExit(
  command: string,
  args: readonly string[],
  cwd: string,
): { code: number | null; stdout: string; stderr: string } {
  const result = spawnSync(command, args, { cwd, env: cleanEnv(), encoding: "utf8" });
  return { code: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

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

  await api["settings.set"].mutate({ key: "autoTitle", value: false });
}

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

      await stack.relay.stop();
      await sleep(800);
      let lost: unknown;
      try {
        await client.api["session.history"].query({ sessionId: session.id });
      } catch (cause) {
        lost = cause;
      }
      expect((lost as { code?: string } | undefined)?.code).toBe("connection_lost");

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

      const stillThere = JSON.parse(await readFile(stack.paths.hostFile, "utf8")) as {
        pid: number;
      };
      expect(stillThere.pid).toBe(hostPid);
      expect(isProcessAlive(hostPid)).toBe(true);

      await waitUntil(
        () => !client.connection.gone,
        15_000,
        "the client to reconnect through the relay",
      );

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
