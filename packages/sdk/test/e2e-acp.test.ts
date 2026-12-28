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
import type { TRPCClient } from "@trpc/client";
import { afterEach, describe, expect, it } from "vitest";

import { pathsFor } from "../src/app/paths.js";
import type { HostRouter } from "../src/plugins/trpc/router.js";
import { connectHost } from "../src/server-client/index.js";

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REPO_ROOT = resolve(PACKAGE_ROOT, "..", "..");
const HOST_CLI = resolve(REPO_ROOT, "packages/host/dist/cli.js");

const FINAL_REPLY = "真机那一轮的最终答复";

const TURN_TIMEOUT_MS = 60_000;

const PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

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

  stop(signal?: NodeJS.Signals): Promise<void>;
}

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

    async stop(signal: NodeJS.Signals = "SIGKILL"): Promise<void> {
      if (exit !== undefined) return;
      child.kill(signal);
      await new Promise<void>((resolve) => {
        child.once("exit", () => resolve());
      });
    },
  };
}

async function seedModel(client: TRPCClient<HostRouter>, base_url: string): Promise<void> {
  await client.models.endpoints.create.mutate({
    endpoint: {
      id: "acp-endpoint",
      name: "ACP fake endpoint",
      api_key: "acp",
      base_url,
      description: "The fake endpoint of this run",
    },
  });
  await client.models.text_models.create.mutate({
    textModel: {
      id: "acp-model",
      name: "ACP fake model",
      endpoint_id: "acp-endpoint",
      model_name: "fake-model",
      family: "chat-completions",
      vision: false,
    },
  });
  await client.settings.set.mutate({ key: "default_model", value: "acp-model" });
  await client.settings.set.mutate({ key: "auto_title", value: false });
}

async function reloadModels(client: TRPCClient<HostRouter>, projectDir: string): Promise<void> {
  const { workspace } = await client.workspace.ensure.mutate({ cwd: projectDir });
  await client.workspace.reload.mutate({ workspace_id: workspace.id });
}

interface Frame {
  readonly session_id: string;
  readonly update: Record<string, unknown>;
}

const open: Stack[] = [];

afterEach(async () => {
  for (const stack of open.splice(0)) await stack.close();
});

interface Stack {
  readonly dataRoot: string;
  readonly projectDir: string;
  readonly fake: FakeLlm;
  readonly acp: Running;

  readonly frames: Frame[];

  readonly agent: ClientContext;
  close(): Promise<void>;
}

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

async function startStack(script: Parameters<typeof startFakeLlm>[0]["script"]): Promise<Stack> {
  const dataRoot = await mkdtemp(join(tmpdir(), "aiz-acp-"));
  const projectDir = join(dataRoot, "proj");
  await mkdir(projectDir, { recursive: true });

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
  const seeding = await connectHost(discovered.url, { token });
  try {
    await seedModel(seeding.client, fake.baseUrl);
    await reloadModels(seeding.client, projectDir);
  } finally {
    await seeding.socket.close();
  }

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

      await stopApp(dataRoot);
      await fake.close();
      await rm(dataRoot, { recursive: true, force: true });
    },
  };
  open.push(stack);
  return stack;
}

function updatesNamed(frames: readonly Frame[], name: string): Record<string, unknown>[] {
  return frames.map((one) => one.update).filter((one) => one["sessionUpdate"] === name);
}

function imagesIn(content: unknown): Record<string, unknown>[] {
  if (!Array.isArray(content)) return [];
  return content.filter(
    (block): block is Record<string, unknown> =>
      typeof block === "object" && block !== null && (block as { type?: unknown }).type === "image",
  );
}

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

function toolNames(frames: readonly Frame[]): string[] {
  return updatesNamed(frames, "tool_call_update").map((one) => String(one["name"] ?? ""));
}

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
            arguments: { path: "probe.txt", with_col_count_map: false },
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
      const initialized = await stack.agent.initialized;
      expect(initialized.response.capabilities?.session).toMatchObject({
        prompt: { image: {} },
        delete: {},
        title: {},
        systemPrompt: {},
      });

      const created = await stack.agent.request(methods.agent.session.new, {
        cwd: stack.projectDir,
        mcpServers: [],
      });
      const configIds = (created.configOptions ?? []).map((one) => one.configId);
      expect(configIds).toEqual(["model", "thinking"]);
      expect((created.configOptions ?? [])[0]).toMatchObject({ currentValue: "acp-model" });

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

      const calls = toolCalls(stack.frames);
      expect(calls.map((one) => one["status"])).toEqual(["pending", "in_progress", "completed"]);
      expect(calls[0]).toMatchObject({ toolCallId: "call_acp_1", name: "inspect_file" });

      const content = calls[2]!["content"] as {
        type: string;
        content: { type: string; text?: string };
      }[];
      expect(content.length).toBeGreaterThan(0);
      expect(content[0]).toMatchObject({ type: "content" });
      expect(JSON.stringify(content)).toContain("lines");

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

      const states = updatesNamed(stack.frames, "state_update");
      expect(states.at(-1)).toMatchObject({ state: "idle", stopReason: "end_turn" });

      const messages = updatesNamed(stack.frames, "agent_message");
      const said = messages.map((one) => textOfBlocks(one["content"])).filter((one) => one !== "");
      expect(said).toContain(FINAL_REPLY);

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

      expect(image["data"]).toBe(PNG_BASE64);
      expect(image["mimeType"]).toBe("image/png");

      const asset_id = (image["_meta"] as { asset_id?: unknown } | undefined)?.asset_id;
      expect(typeof asset_id).toBe("string");
      expect(asset_id).not.toBe("");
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
            arguments: { path: "probe.txt", with_col_count_map: false },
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

      const replayed = stack.frames.slice(before);
      expect(resumed.configOptions?.map((one) => one.configId)).toEqual(["model", "thinking"]);

      const completes = updatesNamed(replayed, "replay_complete");
      expect(completes).toHaveLength(1);

      expect(replayed.at(-1)?.update["sessionUpdate"]).toBe("replay_complete");

      const calls = toolCalls(replayed);
      expect(calls.map((one) => one["status"])).toEqual(["pending", "completed"]);
      const terminal = calls.at(-1)!;
      expect(Array.isArray(terminal["content"])).toBe(true);
      expect((terminal["content"] as unknown[]).length).toBeGreaterThan(0);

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
