import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { startFakeLlm, type FakeLlm } from "@ai-zen/fake-llm";
import type { TRPCClient } from "@trpc/client";
import { describe, expect, it } from "vitest";

import { pathsFor } from "../src/app/paths.js";
import type { HostRouter } from "../src/plugins/trpc/router.js";
import { isProcessAlive } from "../src/server-client/hostFile.js";
import { connectHost } from "../src/server-client/index.js";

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

async function seedModel(client: TRPCClient<HostRouter>, base_url: string): Promise<void> {
  await client.models.endpoints.create.mutate({
    endpoint: {
      id: "relay-endpoint",
      name: "Relay fake endpoint",
      api_key: "relay",
      base_url,
      description: "The fake endpoint of this run",
    },
  });
  await client.models.text_models.create.mutate({
    textModel: {
      id: "relay-model",
      name: "relay-model",
      endpoint_id: "relay-endpoint",
      model_name: "fake-model",
      family: "chat-completions",
      vision: false,
    },
  });
  await client.settings.set.mutate({ key: "default_model", value: "relay-model" });

  await client.settings.set.mutate({ key: "auto_title", value: false });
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
  readonly session_id: string;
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
  client: TRPCClient<HostRouter>,
  session_id: string,
  text: string,
): Promise<Frame[]> {
  const frames: Frame[] = [];
  let started: () => void = () => {};
  const startedAtHost = new Promise<void>((resolve) => {
    started = resolve;
  });
  const subscription = client.session.update.subscribe(
    { session_id },
    {
      onStarted: () => started(),
      onData: (frame) => {
        frames.push(frame as Frame);
      },
    },
  );
  try {
    await startedAtHost;
    await client.session.push.mutate({ session_id, content: text });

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
  } finally {
    subscription.unsubscribe();
  }
  return frames;
}

describe("经中转的宿主（真中转 ＋ 真宿主 ＋ 真客户端）", () => {
  it("一轮对话经中转通了：客户端按地址连上去，一句问一句答", async () => {
    const stack = await startStack();
    const { client, socket } = await connectHost(stack.url, { token: stack.token });
    try {
      await seedModel(client, stack.fake.baseUrl);
      const { workspace } = await client.workspace.ensure.mutate({ cwd: stack.projectDir });
      await client.workspace.reload.mutate({ workspace_id: workspace.id });
      const { session } = await client.session.create.mutate({ workspace_id: workspace.id });
      await client.session.wake.mutate({ session_id: session.id });
      const frames = await runOneTurn(client, session.id, "经中转说一句");

      expect(
        frames.some(
          (frame) =>
            frame.update.sessionUpdate === "user_message" &&
            textOf(frame.update.message) === "经中转说一句",
        ),
      ).toBe(true);
      const history = await client.session.history.query({ session_id: session.id });
      const assistant = history.messages.filter((message) => message.role === "assistant");
      expect(assistant.map((message) => textOf(message))).toContain(FAKE_REPLY);

      expect(stack.relay.output()).toContain(`host registered hostId=${stack.hostId}`);
      expect(stack.relay.output()).toContain("client attached hostId=");
    } finally {
      await socket.close();
      await stopApp(stack.dataRoot);
      await stack.relay.stop();
      await stack.fake.close();
      await rm(stack.dataRoot, { recursive: true, force: true });
    }
  }, 60_000);

  it("断线重连：中转停了再起，挂着的调用不断，中转回来后同一个 client 接着把同一段会话跑下去", async () => {
    const stack = await startStack();

    const { client, socket } = await connectHost(stack.url, { token: stack.token });
    const hostPid = stack.appPid;
    let relayAgain: Running | undefined;
    try {
      await seedModel(client, stack.fake.baseUrl);
      const { workspace } = await client.workspace.ensure.mutate({ cwd: stack.projectDir });
      await client.workspace.reload.mutate({ workspace_id: workspace.id });
      const { session } = await client.session.create.mutate({ workspace_id: workspace.id });
      await client.session.wake.mutate({ session_id: session.id });
      await runOneTurn(client, session.id, "断线之前那一句");

      await stack.relay.stop();
      await sleep(800);

      // 断线期间发出去的那一次调用不报错也不回来：它挂在那里等 socket 回来再送
      let answered = false;
      const pending = client.session.history.query({ session_id: session.id }).then((history) => {
        answered = true;
        return history;
      });
      await sleep(800);
      expect(answered).toBe(false);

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

      const history = await pending;
      expect(history.messages.length).toBeGreaterThan(0);

      const frames = await runOneTurn(client, session.id, "断线之后那一句");
      expect(
        frames.some(
          (frame) =>
            frame.update.sessionUpdate === "agent_message" &&
            textOf(frame.update.message) === FAKE_REPLY,
        ),
      ).toBe(true);
      const after = await client.session.history.query({ session_id: session.id });
      expect(textOf(after.messages.find((message) => message.role === "user"))).toBe(
        "断线之前那一句",
      );
      expect(
        after.messages
          .filter((message) => message.role === "assistant")
          .map((message) => textOf(message)),
      ).toEqual([FAKE_REPLY, FAKE_REPLY]);
    } finally {
      await socket.close();
      await relayAgain?.stop();
      await stopApp(stack.dataRoot);
      await stack.relay.stop();
      await stack.fake.close();
      await rm(stack.dataRoot, { recursive: true, force: true });
    }
  }, 90_000);
});
