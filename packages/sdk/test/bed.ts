import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import type { ToolCallContext } from "@ai-zen/agents-core";

import { BuiltinToolsPlugin } from "../src/plugins/builtin-tools/index.js";
import { HandoffPlugin } from "../src/plugins/handoff/index.js";
import { McpPlugin } from "../src/plugins/mcp/index.js";
import { Mcp } from "../src/plugins/mcp/Mcp.js";
import { PeerSessionsPlugin } from "../src/plugins/peer-sessions/index.js";
import { SkillsPlugin } from "../src/plugins/skills/index.js";
import { UserToolsPlugin } from "../src/plugins/user-tools/index.js";

import { App, type Paths } from "../src/app/App.js";
import { pathsFor } from "../src/app/paths.js";
import type { FactoryDocuments } from "../src/app/seed.js";
import { MemoryBlobs } from "../src/plugins/memory-blobs/MemoryBlobs.js";
import { MemoryStore } from "../src/plugins/memory-store/MemoryStore.js";
import { MemoryStorePlugin } from "../src/plugins/memory-store/index.js";
import type { Store } from "../src/store/Store.js";
import { MemoryBlobsPlugin } from "../src/plugins/memory-blobs/index.js";
import { DefinitionsPlugin } from "../src/plugins/definitions/index.js";
import { ConfigPlugin } from "../src/plugins/config/index.js";
import { SettingsPlugin } from "../src/plugins/settings/index.js";

export type McpFixture = "official-elicit-server.mjs" | "official-legacy-elicit-server.mjs";

export function fixturePath(name: McpFixture): string {
  return fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));
}

export function stdioServer(
  name: McpFixture,
  tag: string,
): {
  readonly command: string;
  readonly args: readonly string[];
} {
  return { command: process.execPath, args: [fixturePath(name), `--tag=${tag}`] };
}

export function pathsUnder(root: string): Paths {
  return { ...pathsFor(join(root, "data")), homeDir: join(root, "home") };
}

export async function tempDir(prefix = "agents-mcp-"): Promise<string> {
  return await mkdtemp(join(tmpdir(), prefix));
}

export interface McpTestbed {
  readonly root: string;

  readonly cwd: string;
  readonly paths: Paths;
  readonly app: App;

  readonly store: MemoryStore;

  readonly mcp: Mcp;

  dispose(): Promise<void>;
}

export function testSeed(): FactoryDocuments {
  return {
    config: {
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
      maxToolOutput: 32_768,
      abortedMessageStrategy: "keep",
      abortedToolRoundStrategy: "fill",
      language: "en",
      viewMode: "detailed",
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
      },
    },
    mcp: { mcpServers: {} },
  };
}

export async function testbed(
  prefix?: string,
  options: { readonly start?: boolean } = {},
): Promise<McpTestbed> {
  const root = await tempDir(prefix);
  const cwd = join(root, "project");
  await mkdir(cwd, { recursive: true });
  const paths = pathsUnder(root);
  const app = new App({
    paths,
    seed: testSeed(),
  });
  const store = new MemoryStore();
  app.use(new MemoryStorePlugin(store));
  app.use(new MemoryBlobsPlugin(new MemoryBlobs()));
  app.use(new SettingsPlugin());
  app.use(new ConfigPlugin());
  app.use(new DefinitionsPlugin());

  for (const plugin of [
    new BuiltinToolsPlugin(),
    new UserToolsPlugin(),
    new SkillsPlugin(),
    new McpPlugin(),
    new PeerSessionsPlugin(),
    new HandoffPlugin(),
  ]) {
    app.use(plugin);
  }
  if (options.start ?? true) await app.start();
  return {
    root,
    cwd,
    paths,
    app,
    store,
    get mcp(): Mcp {
      const service = app.mcp;
      if (service === undefined) throw new Error("测试台没有装上 mcp 服务");
      return service;
    },
    async dispose() {
      try {
        await app.stop();
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
  };
}

export async function writeJson(file: string, value: unknown): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(value, null, 2)}\n`, "utf-8");
}

export async function writeSettings(paths: Paths, text: string): Promise<void> {
  await mkdir(dirname(paths.settingsFile), { recursive: true });
  await writeFile(paths.settingsFile, text, "utf-8");
}

export async function readJson(file: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(file, "utf-8")) as Record<string, unknown>;
}

export async function writeServers(file: string, servers: Record<string, unknown>): Promise<void> {
  await writeJson(file, { mcpServers: servers });
}

export function pidsOf(tag: string): number[] {
  const listed = spawnSync("pgrep", ["-f", tag], { encoding: "utf-8" });

  if (listed.error !== undefined) {
    throw new Error(`这一格要 \`pgrep\` 才找得到那台子进程：${String(listed.error)}`);
  }

  if (listed.status !== 0 || typeof listed.stdout !== "string") return [];
  return listed.stdout
    .split("\n")
    .map((line) => Number(line.trim()))
    .filter((pid) => Number.isInteger(pid) && pid > 0);
}

export interface BedClock {
  readonly now: () => number;

  wait(ms: number): Promise<void>;
}

export const bedClock: BedClock = {
  now: () => Date.now(),
  wait: async (ms) => {
    await new Promise((done) => setTimeout(done, ms));
  },
};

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

    await clock.wait(5);
  }
}

export async function killServer(tag: string): Promise<void> {
  await until(() => pidsOf(tag).length > 0, `子进程「${tag}」起来`);
  for (const pid of pidsOf(tag)) process.kill(pid, "SIGKILL");
  await until(() => pidsOf(tag).length === 0, `子进程「${tag}」被收掉`);
}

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

export function seedCatalog(store: Store, document: Record<string, unknown>): void {
  const rowsOf = (value: unknown): record[] => (Array.isArray(value) ? (value as record[]) : []);
  for (const row of rowsOf(document.endpoints)) store.endpoints.put(row);
  for (const row of rowsOf(document.models)) store.models.put(row);
  for (const row of rowsOf(document.imageModels)) store.imageModels.put(row);
}

export interface FrameFeed {
  readonly iterable: AsyncIterable<unknown>;
  push(frame: unknown): void;
  end(): void;
  fail(cause: unknown): void;
  readonly closed: boolean;
}

export function frameFeed(): FrameFeed {
  const queue: unknown[] = [];
  let waiting: (() => void) | undefined;
  let done = false;
  let broke: { readonly cause: unknown } | undefined;
  let closed = false;

  const wake = (): void => {
    const once = waiting;
    waiting = undefined;
    once?.();
  };

  const iterable: AsyncIterable<unknown> = {
    [Symbol.asyncIterator](): AsyncIterator<unknown> {
      return {
        async next(): Promise<IteratorResult<unknown>> {
          for (;;) {
            if (queue.length > 0) return { done: false, value: queue.shift() };
            if (broke !== undefined) throw broke.cause;
            if (done) return { done: true, value: undefined };
            await new Promise<void>((resolve) => {
              waiting = resolve;
            });
          }
        },
        async return(): Promise<IteratorResult<unknown>> {
          closed = true;
          done = true;
          wake();
          return { done: true, value: undefined };
        },
      };
    },
  };

  return {
    iterable,
    push(frame: unknown): void {
      queue.push(frame);
      wake();
    },
    end(): void {
      done = true;
      wake();
    },
    fail(cause: unknown): void {
      broke = { cause };
      wake();
    },
    get closed(): boolean {
      return closed;
    },
  };
}

type record = { readonly id: string; readonly [key: string]: unknown };
