import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { App } from "../../app/App.js";
import { MemoryBlobs } from "../../plugins/memory-blobs/MemoryBlobs.js";
import { MemoryStore } from "../../plugins/memory-store/MemoryStore.js";
import { pathsUnder, seedCatalog, tempDir, testSeed, writeSettings } from "../../../test/bed.js";
import { MemoryStorePlugin } from "../../plugins/memory-store/index.js";
import { MemoryBlobsPlugin } from "../../plugins/memory-blobs/index.js";
import { DefinitionsPlugin } from "../../plugins/definitions/index.js";
import { ConfigPlugin } from "../../plugins/config/index.js";
import { SettingsPlugin } from "../../plugins/settings/index.js";

const CHAT = "chat-face";
const RESPONSES = "responses-face";
const MESSAGES = "messages-face";

const CONFIG = {
  version: 2,
  endpoints: [{ id: "face", baseUrl: "http://127.0.0.1:1/v1", apiKey: "system-prompt-test" }],
  models: [
    { id: CHAT, endpointId: "face", modelName: CHAT, family: "chat-completions" },
    { id: RESPONSES, endpointId: "face", modelName: RESPONSES, family: "openai-responses" },
    { id: MESSAGES, endpointId: "face", modelName: MESSAGES, family: "anthropic-messages" },
  ],
};

const DEFINITION_PROMPT = "You are the system prompt testbed assistant.";

const PROMPT = "Always answer in one short sentence.";

const opened: { readonly root: string }[] = [];

afterEach(async () => {
  for (const one of opened.splice(0)) await rm(one.root, { recursive: true, force: true });
});

interface HistoryRow {
  readonly role?: string;
  readonly content?: unknown;
  readonly hidden?: boolean;
}

interface Bench {
  readonly app: App;
  readonly workspaceId: string;

  readonly memoryFile: string;

  create(systemPrompt?: string): Promise<string>;

  historyOf(sessionId: string): Promise<readonly HistoryRow[]>;

  resume(sessionId: string, systemPrompt?: string): Promise<void>;

  count(): Promise<number>;
}

async function hostFor(defaultModel: string): Promise<Bench> {
  const root = await tempDir("agents-system-prompt-");
  opened.push({ root });
  const cwd = join(root, "project");
  await mkdir(cwd, { recursive: true });
  const paths = pathsUnder(root);
  await mkdir(paths.agentsDir, { recursive: true });
  await writeFile(
    join(paths.agentsDir, "default.json"),
    JSON.stringify({
      version: 2,
      id: "default",
      name: "System prompt testbed",
      messages: [{ role: "system", content: DEFINITION_PROMPT }],
      custom: true,
      permissions: {
        tools: { allow: ["*"] },
        skills: { allow: [] },
        mcps: { allow: [] },
      },
    }),
    "utf-8",
  );

  await writeSettings(paths, JSON.stringify({ defaultModel }));

  const app = new App({
    paths,
    seed: testSeed(),
    log: { info: () => undefined, warn: () => undefined, error: () => undefined },
  });
  const store = new MemoryStore();
  app.use(new MemoryStorePlugin(store));
  app.use(new MemoryBlobsPlugin(new MemoryBlobs()));
  app.use(new SettingsPlugin());
  app.use(new ConfigPlugin());
  app.use(new DefinitionsPlugin());
  seedCatalog(store, CONFIG);

  await app.start();

  const workspaceId = app.workspaces.ensure(cwd).id;

  return {
    app,
    workspaceId,
    memoryFile: paths.memoryFile,
    async create(systemPrompt) {
      const created = await app.sessions.createIn(
        workspaceId,
        systemPrompt === undefined ? {} : { systemPrompt },
      );
      return created.id;
    },
    async resume(sessionId, systemPrompt) {
      await app.sessions.resume(sessionId, systemPrompt);
    },
    async historyOf(sessionId) {
      return await app.sessions.historyOf(sessionId);
    },
    async count() {
      return (await app.sessions.listViews()).length;
    },
  };
}

describe("Sessions.createIn 的 systemPrompt", () => {
  it("messages 面：拒 -32602 那一档，而且一行会话都不建", async () => {
    const bench = await hostFor(MESSAGES);
    expect(await bench.count()).toBe(0);

    await expect(bench.create(PROMPT)).rejects.toMatchObject({ category: "invalid-params" });

    expect(await bench.count()).toBe(0);
  });

  it("那一句里说清是哪台模型：收不了的是它，不是「参数写错了」", async () => {
    const bench = await hostFor(MESSAGES);

    await expect(bench.create(PROMPT)).rejects.toThrow(MESSAGES);
  });

  it("chat 面：尾部多出一条 role: system，正文就是给的那一段", async () => {
    const bench = await hostFor(CHAT);

    const sessionId = await bench.create(PROMPT);
    const messages = await bench.historyOf(sessionId);

    expect(messages.at(-1)).toMatchObject({ role: "system", content: PROMPT });

    expect(messages.at(-1)?.hidden).toBe(true);

    expect(messages[0]).toMatchObject({ role: "system", content: DEFINITION_PROMPT });
    expect(String(messages.at(-2)?.content)).toContain(bench.memoryFile);
  });

  it("responses 面：同样收得下（位置保得住的那一族）", async () => {
    const bench = await hostFor(RESPONSES);

    const sessionId = await bench.create(PROMPT);
    const messages = await bench.historyOf(sessionId);

    expect(messages.at(-1)).toMatchObject({ role: "system", content: PROMPT });
  });

  it("不带这一格：历史上一条客户端提示词都没有（这一笔之前逐字相同）", async () => {
    const bench = await hostFor(MESSAGES);

    const sessionId = await bench.create();
    const messages = await bench.historyOf(sessionId);

    expect(messages.some((message) => message.content === PROMPT)).toBe(false);
  });
});

describe("Sessions.resume 的 systemPrompt", () => {
  it("同一段正文：历史长度不动，尾部还是那一条", async () => {
    const bench = await hostFor(CHAT);
    const sessionId = await bench.create(PROMPT);
    const before = await bench.historyOf(sessionId);

    await bench.resume(sessionId, PROMPT);

    const after = await bench.historyOf(sessionId);
    expect(after).toHaveLength(before.length);
    expect(after.filter((message) => message.content === PROMPT)).toHaveLength(1);
  });

  it("不同的正文：尾部多出一条（原来那一条留着）", async () => {
    const bench = await hostFor(CHAT);
    const sessionId = await bench.create(PROMPT);
    const before = await bench.historyOf(sessionId);

    await bench.resume(sessionId, "Answer in two sentences.");

    const after = await bench.historyOf(sessionId);
    expect(after).toHaveLength(before.length + 1);
    expect(after.at(-1)).toMatchObject({ role: "system", content: "Answer in two sentences." });

    expect(after.filter((message) => message.content === PROMPT)).toHaveLength(1);
  });

  it("建会话时没带、现在带了：按同一道门追加在尾部", async () => {
    const bench = await hostFor(RESPONSES);
    const sessionId = await bench.create();
    const before = await bench.historyOf(sessionId);

    await bench.resume(sessionId, PROMPT);

    const after = await bench.historyOf(sessionId);
    expect(after).toHaveLength(before.length + 1);
    expect(after.at(-1)).toMatchObject({ role: "system", content: PROMPT });
  });

  it("messages 面：带新的一段就拒，历史一个字不动", async () => {
    const bench = await hostFor(MESSAGES);
    const sessionId = await bench.create();
    const before = await bench.historyOf(sessionId);

    await expect(bench.resume(sessionId, PROMPT)).rejects.toMatchObject({
      category: "invalid-params",
    });

    const after = await bench.historyOf(sessionId);
    expect(after).toHaveLength(before.length);
  });

  it("不带这一格：什么都不做（叫醒照旧）", async () => {
    const bench = await hostFor(MESSAGES);
    const sessionId = await bench.create();
    const before = await bench.historyOf(sessionId);

    await bench.resume(sessionId);

    expect(await bench.historyOf(sessionId)).toHaveLength(before.length);
  });
});
