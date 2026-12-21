import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { AgentNS, Model } from "@ai-zen/agents-core";
import type { ChatRequest, ModelDeclaration } from "@ai-zen/agents-core";
import { afterEach, describe, expect, it } from "vitest";

import { App, type AppDeps, type Paths } from "../../app/App.js";
import type { EndpointModelOptions } from "../models/EndpointModel.js";
import { MODEL_FAMILIES } from "../models/registry.js";
import { MemoryBlobs } from "../../plugins/memory-blobs/MemoryBlobs.js";
import { MemoryBlobsPlugin } from "../../plugins/memory-blobs/index.js";
import { DefinitionsPlugin } from "../../plugins/definitions/index.js";
import { ConfigPlugin } from "../../plugins/config/index.js";
import { SettingsPlugin } from "../../plugins/settings/index.js";
import { MemoryStore } from "../../plugins/memory-store/MemoryStore.js";
import { MemoryStorePlugin } from "../../plugins/memory-store/index.js";
import { SqliteStore } from "../../plugins/sqlite-store/SqliteStore.js";
import { SqliteStorePlugin } from "../../plugins/sqlite-store/index.js";
import type { MessageRow, Store } from "../../store/Store.js";
import { pathsUnder, seedCatalog, tempDir, testSeed, writeSettings } from "../../../test/bed.js";
import { PROMPT_SOURCE_LABEL } from "./prompt.js";

const REPLY = "假答复";

const PROMPT_V1 = "You are the prompt-history testbed assistant, version one.";
const PROMPT_V2 = "You are the prompt-history testbed assistant, version two.";

const fixture = { requests: [] as { role: string; content: string }[][] };

function plain(content: AgentNS.MessageContent | undefined): string {
  if (typeof content === "string") return content;
  if (content === undefined) return "";
  return content
    .map((section) => (section.type === "text" ? section.text : ""))
    .filter((text) => text !== "")
    .join("\n");
}

class EchoModel extends Model<{ signal?: AbortSignal; onopen?: () => void }> {
  readonly id = "prompt-model";
  readonly declaration: ModelDeclaration = { input: ["text"], tools: false };

  constructor(readonly options: EndpointModelOptions) {
    super();
  }

  async *run(
    request: ChatRequest,
    init?: { signal?: AbortSignal; onopen?: () => void },
  ): AsyncIterable<AgentNS.Delta> {
    init?.onopen?.();
    fixture.requests.push(
      request.messages.map((message) => ({ role: message.role, content: plain(message.content) })),
    );
    yield { content: REPLY };
  }

  protected formatBody(): unknown {
    throw new Error("EchoModel 覆盖了 run，formatBody 不该被调到");
  }
  protected async post(): Promise<AsyncIterable<unknown>> {
    throw new Error("EchoModel 覆盖了 run，post 不该被调到");
  }
  protected async *formatStream(): AsyncIterable<AgentNS.Delta> {
    throw new Error("EchoModel 覆盖了 run，formatStream 不该被调到");
  }
  protected formatError(error: unknown): never {
    throw error;
  }
}

const PROMPT_FAMILY = "test-prompt-history";
MODEL_FAMILIES[PROMPT_FAMILY] = EchoModel;

const PROMPT_CONFIG = {
  version: 2,
  endpoints: [{ id: "prompt-endpoint", baseUrl: "http://127.0.0.1:1/v1", apiKey: "prompt-test" }],
  models: [
    {
      id: "prompt-model",
      endpointId: "prompt-endpoint",
      modelName: "prompt-model",
      family: PROMPT_FAMILY,
    },
  ],
};

const opened: { readonly root: string; readonly app: App }[] = [];

afterEach(async () => {
  fixture.requests = [];
  for (const one of opened.splice(0)) {
    await one.app.stop().catch(() => undefined);
    await rm(one.root, { recursive: true, force: true });
  }
});

function definitionOf(prompt: string): Record<string, unknown> {
  return {
    version: 2,
    id: "default",
    name: "Prompt history testbed",
    messages: [{ role: "system", content: prompt }],
    custom: true,
    permissions: {
      tools: { allow: ["*"] },
      skills: { allow: [] },
      mcps: { allow: [] },
    },
  };
}

interface Bench {
  readonly app: App;
  readonly paths: Paths;

  readonly writeDefinition: (prompt: string) => Promise<void>;

  readonly newSession: () => string;
}

async function bench(database: "memory" | "sqlite" = "memory"): Promise<Bench> {
  const root = await tempDir("agents-prompt-");
  const cwd = join(root, "project");
  await mkdir(cwd, { recursive: true });
  const paths = pathsUnder(root);
  await mkdir(paths.agentsDir, { recursive: true });
  await writeFile(
    join(paths.agentsDir, "default.json"),
    JSON.stringify(definitionOf(PROMPT_V1)),
    "utf-8",
  );

  const { app, store } = await mount(paths, database);

  opened.push({ root, app });
  await boot(app, store);
  return {
    app,
    paths,
    writeDefinition: async (prompt) => {
      await writeFile(
        join(paths.agentsDir, "default.json"),
        JSON.stringify(definitionOf(prompt)),
        "utf-8",
      );
    },
    newSession: () => {
      const workspace = app.workspaces.ensure(cwd);
      const row = app.sessions.create({ workspaceId: workspace.id, agentId: "default" });

      app.sessions.patch(row.id, { name: `会话 ${row.id}`, nameSource: "user" });
      return row.id;
    },
  };
}

async function mount(
  paths: Paths,
  database: "memory" | "sqlite",
): Promise<{ readonly app: App; readonly store: Store }> {
  const deps: AppDeps = {
    paths,
    seed: testSeed(),
    log: { info: () => undefined, warn: () => undefined, error: () => undefined },
  };
  await writeSettings(paths, JSON.stringify({ defaultModel: "prompt-model" }));
  const store: Store =
    database === "sqlite" ? new SqliteStore(paths.databaseFile) : new MemoryStore();
  const app = new App(deps);
  app.use(
    database === "sqlite"
      ? new SqliteStorePlugin(store as SqliteStore)
      : new MemoryStorePlugin(store as MemoryStore),
  );
  app.use(new MemoryBlobsPlugin(new MemoryBlobs()));
  app.use(new SettingsPlugin());
  app.use(new ConfigPlugin());
  app.use(new DefinitionsPlugin());
  return { app, store };
}

async function boot(app: App, store: Store): Promise<void> {
  seedCatalog(store, PROMPT_CONFIG);
  await app.start();
}

function rowsOf(app: App, sessionId: string): MessageRow[] {
  return app.store.sessionMessages.listBySession(sessionId);
}

function headOf(app: App, sessionId: string): MessageRow[] {
  return rowsOf(app, sessionId).filter(
    (message) => message.source?.kind === "system" && message.source.label === PROMPT_SOURCE_LABEL,
  );
}

function textOf(message: { readonly content?: AgentNS.MessageContent } | undefined): string {
  return typeof message?.content === "string" ? message.content : "";
}

describe("头部那几条提示词跟着历史走", () => {
  it("① 改定义（写盘 ＋ 重装）前后：头部与整段历史逐字节不变，给模型的请求体也照旧", async () => {
    const { app, newSession } = await bench();
    const sessionId = newSession();
    const live = await app.sessions.wake(sessionId);
    const ended = new Promise<void>((done) => live.onTurnEnded(() => done()));
    live.push({ content: "第一句" });
    await ended;

    const before = rowsOf(app, sessionId);
    expect(textOf(headOf(app, sessionId)[0])).toBe(PROMPT_V1);
    expect(fixture.requests[0]?.[0]).toEqual({ role: "system", content: PROMPT_V1 });

    const updated = await app.definitions.update("default", {
      messages: [{ role: "system", content: PROMPT_V2 }],
    });
    expect(JSON.stringify(updated.messages)).toContain(PROMPT_V2);

    expect(JSON.stringify(app.definitions.document("default")?.messages)).toContain(PROMPT_V2);

    expect(JSON.stringify(rowsOf(app, sessionId))).toBe(JSON.stringify(before));
    expect(textOf(headOf(app, sessionId)[0])).toBe(PROMPT_V1);

    const reloaded = await app.sessions.wake(sessionId);
    expect(reloaded).not.toBe(live);
    expect(reloaded.agent.messages.map((message) => plain(message.content))).toEqual([
      PROMPT_V1,
      ...before.slice(1).map((message) => plain(message.content)),
    ]);
    expect(reloaded.agent.messages.map((message) => message.id)).toEqual(
      before.map((message) => message.id),
    );

    const next = new Promise<void>((done) => reloaded.onTurnEnded(() => done()));
    reloaded.push({ content: "第二句" });
    await next;
    expect(fixture.requests.at(-1)?.[0]).toEqual({ role: "system", content: PROMPT_V1 });
  }, 30_000);

  it("② 重启宿主之后：头部与重启前逐字节相同（盘上那份定义已经是新的一句）", async () => {
    const { app, paths, newSession } = await bench("sqlite");
    const sessionId = newSession();
    const live = await app.sessions.wake(sessionId);
    const ended = new Promise<void>((done) => live.onTurnEnded(() => done()));
    live.push({ content: "重启前那句话" });
    await ended;
    const before = rowsOf(app, sessionId);
    expect(textOf(headOf(app, sessionId)[0])).toBe(PROMPT_V1);

    await app.stop();
    await writeFile(
      join(paths.agentsDir, "default.json"),
      JSON.stringify(definitionOf(PROMPT_V2)),
      "utf-8",
    );

    const { app: restarted, store: restartedStore } = await mount(paths, "sqlite");
    opened.push({ root: paths.dataRoot, app: restarted });
    await boot(restarted, restartedStore);
    expect(JSON.stringify(restarted.definitions.document("default")?.messages)).toContain(
      PROMPT_V2,
    );

    expect(JSON.stringify(rowsOf(restarted, sessionId))).toBe(JSON.stringify(before));
    const again = await restarted.sessions.wake(sessionId);
    expect(again.agent.messages.map((message) => plain(message.content))).toEqual(
      before.map((message) => plain(message.content)),
    );
    expect(again.agent.messages[0]?.id).toBe(before[0]?.id);
    expect(textOf(again.agent.messages[0])).toBe(PROMPT_V1);

    fixture.requests = [];
    const next = new Promise<void>((done) => again.onTurnEnded(() => done()));
    again.push({ content: "重启之后那句话" });
    await next;
    expect(fixture.requests[0]?.[0]).toEqual({ role: "system", content: PROMPT_V1 });
  }, 30_000);

  it("③ 新开的会话拿到的是新定义（改完之后建的那一段）", async () => {
    const { app, newSession } = await bench();
    const first = newSession();
    expect(textOf(headOf(app, first)[0])).toBe(PROMPT_V1);

    await app.definitions.update("default", { messages: [{ role: "system", content: PROMPT_V2 }] });
    const second = newSession();
    expect(textOf(headOf(app, second)[0])).toBe(PROMPT_V2);

    expect(textOf(headOf(app, first)[0])).toBe(PROMPT_V1);
  }, 30_000);
});
