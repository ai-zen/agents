import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { AgentNS, Model } from "@ai-zen/agents-core";
import type { ChatRequest, ModelDeclaration } from "@ai-zen/agents-core";
import { afterEach, describe, expect, it } from "vitest";

import { App, type AppDeps, type Paths } from "../../app/App.js";
import type { EndpointModelOptions } from "../models/EndpointModel.js";
import { MODEL_FAMILIES } from "../models/registry.js";
import { MemoryBlobs } from "../memory-blobs/MemoryBlobs.js";
import { MemoryBlobsPlugin } from "../memory-blobs/index.js";
import { MemoryStore } from "../memory-store/MemoryStore.js";
import { MemoryStorePlugin } from "../memory-store/index.js";
import { SqliteStore } from "../sqlite-store/SqliteStore.js";
import { SqliteStorePlugin } from "../sqlite-store/index.js";
import type { MessageRow, Store } from "../../store/Store.js";
import { pathsUnder, seedCatalog, tempDir, testSeed, writeSettings } from "../../../test/bed.js";
import { isPromptRow, PROMPT_SOURCE_LABEL } from "./prompt.js";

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
  endpoints: [{ id: "prompt-endpoint", base_url: "http://127.0.0.1:1/v1", api_key: "prompt-test" }],
  text_models: [
    {
      id: "prompt-model",
      endpoint_id: "prompt-endpoint",
      model_name: "prompt-model",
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

  readonly newSession: () => Promise<string>;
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
    newSession: async () => {
      const workspace = await app.workspaces.ensure(cwd);
      const row = await app.sessions.create({ workspace_id: workspace.id, agent_id: "default" });

      await app.sessions.patch(row.id, { name: `会话 ${row.id}`, name_source: "user" });
      return row.id;
    },
  };
}

async function mount(
  paths: Paths,
  database: "memory" | "sqlite",
): Promise<{ readonly app: App; readonly store: Store }> {
  const deps: AppDeps = {
    without: ["sqlite-store", "file-blobs"],
    paths,
    seed: testSeed(),
    log: { info: () => undefined, warn: () => undefined, error: () => undefined },
  };
  await writeSettings(paths, JSON.stringify({ default_model: "prompt-model" }));
  const store: Store =
    database === "sqlite" ? await SqliteStore.open(paths.databaseFile) : new MemoryStore();
  const app = new App(deps);
  app.use(
    database === "sqlite"
      ? new SqliteStorePlugin(store as SqliteStore)
      : new MemoryStorePlugin(store as MemoryStore),
  );
  app.use(new MemoryBlobsPlugin(new MemoryBlobs()));
  await seedCatalog(paths, PROMPT_CONFIG);
  return { app, store };
}

async function boot(app: App, store: Store): Promise<void> {
  await app.start();
}

async function rowsOf(app: App, session_id: string): Promise<MessageRow[]> {
  return await app.store.sessionMessages.listBySession(session_id);
}

async function headOf(app: App, session_id: string): Promise<MessageRow[]> {
  return (await rowsOf(app, session_id)).filter(
    (message) => message.source?.kind === "system" && message.source.label === PROMPT_SOURCE_LABEL,
  );
}

function textOf(message: { readonly content?: AgentNS.MessageContent } | undefined): string {
  return typeof message?.content === "string" ? message.content : "";
}

describe("旧会话的中文 source label", () => {
  it("旧标签「助手定义」仍被当作助手定义那一行", () => {
    expect(isPromptRow({ source: { kind: "system", label: PROMPT_SOURCE_LABEL } })).toBe(true);
    expect(isPromptRow({ source: { kind: "system", label: "助手定义" } })).toBe(true);
    expect(isPromptRow({ source: { kind: "system", label: "memory" } })).toBe(false);
  });
});

describe("头部那几条提示词跟着历史走", () => {
  it("① 改定义（写盘 ＋ 重装）前后：头部与整段历史逐字节不变，给模型的请求体也照旧", async () => {
    const { app, newSession } = await bench();
    const session_id = await newSession();
    const live = await app.sessions.wake(session_id);
    const ended = new Promise<void>((done) => live.onTurnEnded(() => done()));
    await live.push({ content: "第一句" });
    await ended;

    const before = await rowsOf(app, session_id);
    expect(textOf((await headOf(app, session_id))[0])).toBe(PROMPT_V1);
    expect(fixture.requests[0]?.[0]).toEqual({ role: "system", content: PROMPT_V1 });

    const updated = await app.agents.update("default", {
      messages: [{ role: "system", content: PROMPT_V2 }],
    });
    expect(JSON.stringify(updated.messages)).toContain(PROMPT_V2);

    expect(JSON.stringify(app.agents.document("default")?.messages)).toContain(PROMPT_V2);

    expect(JSON.stringify(await rowsOf(app, session_id))).toBe(JSON.stringify(before));
    expect(textOf((await headOf(app, session_id))[0])).toBe(PROMPT_V1);

    const reloaded = await app.sessions.wake(session_id);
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
    const session_id = await newSession();
    const live = await app.sessions.wake(session_id);
    const ended = new Promise<void>((done) => live.onTurnEnded(() => done()));
    await live.push({ content: "重启前那句话" });
    await ended;
    const before = await rowsOf(app, session_id);
    expect(textOf((await headOf(app, session_id))[0])).toBe(PROMPT_V1);

    await app.stop();
    await writeFile(
      join(paths.agentsDir, "default.json"),
      JSON.stringify(definitionOf(PROMPT_V2)),
      "utf-8",
    );

    const { app: restarted, store: restartedStore } = await mount(paths, "sqlite");
    opened.push({ root: paths.dataRoot, app: restarted });
    await boot(restarted, restartedStore);
    expect(JSON.stringify(restarted.agents.document("default")?.messages)).toContain(PROMPT_V2);

    expect(JSON.stringify(await rowsOf(restarted, session_id))).toBe(JSON.stringify(before));
    const again = await restarted.sessions.wake(session_id);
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
    const first = await newSession();
    expect(textOf((await headOf(app, first))[0])).toBe(PROMPT_V1);

    await app.agents.update("default", { messages: [{ role: "system", content: PROMPT_V2 }] });
    const second = await newSession();
    expect(textOf((await headOf(app, second))[0])).toBe(PROMPT_V2);

    expect(textOf((await headOf(app, first))[0])).toBe(PROMPT_V1);
  }, 30_000);
});
