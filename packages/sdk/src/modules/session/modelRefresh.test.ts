import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { AgentNS, Model } from "@ai-zen/agents-core";
import type { ChatRequest, ModelDeclaration } from "@ai-zen/agents-core";
import { afterEach, describe, expect, it } from "vitest";

import { App, type AppDeps, type Paths } from "../../app/App.js";
import { modelsController } from "../models/controller.js";
import type { EndpointModelOptions } from "../models/EndpointModel.js";
import { MODEL_FAMILIES } from "../models/registry.js";
import { resolveModel } from "../models/resolveModel.js";
import { MemoryBlobs } from "../../store/MemoryBlobs.js";
import { MemoryStore } from "../../store/MemoryStore.js";
import type { Session } from "./Session.js";
import { pathsUnder, seedCatalog, tempDir, testSeed } from "../../../test/bed.js";
import { reloadWorkspace } from "../workspace/reload.js";

class KeyModel extends Model<{ signal?: AbortSignal; onopen?: () => void }> {
  readonly declaration: ModelDeclaration = { input: ["text"], tools: true };

  constructor(readonly options: EndpointModelOptions) {
    super();
  }

  get id(): string {
    return this.options.id;
  }

  async *run(
    _request: ChatRequest,
    init?: { signal?: AbortSignal; onopen?: () => void },
  ): AsyncIterable<AgentNS.Delta> {
    init?.onopen?.();
    yield { content: "好的" };
  }

  protected formatBody(): unknown {
    throw new Error("KeyModel 覆盖了 run，formatBody 不该被调到");
  }
  protected async post(): Promise<AsyncIterable<unknown>> {
    throw new Error("KeyModel 覆盖了 run，post 不该被调到");
  }
  protected async *formatStream(): AsyncIterable<AgentNS.Delta> {
    throw new Error("KeyModel 覆盖了 run，formatStream 不该被调到");
  }
  protected formatError(error: unknown): never {
    throw error;
  }
}

const KEY_FAMILY = "test-model-refresh";
MODEL_FAMILIES[KEY_FAMILY] = KeyModel;

const CONFIG = {
  version: 2,
  endpoints: [
    {
      id: "ep",
      name: "EP",
      baseUrl: "http://127.0.0.1:1/v1",
      apiKey: "key-1",
      description: "",
    },
    {
      id: "ep2",
      name: "EP2",
      baseUrl: "http://127.0.0.1:2/v1",
      apiKey: "key-2-1",
      description: "",
    },
  ],
  models: [
    {
      id: "ep-model",
      name: "EP model",
      endpointId: "ep",
      modelName: "ep-model",
      family: KEY_FAMILY,
      reasoningLevels: ["low", "high"],
      defaultParams: { temperature: 0.2 },
    },
    {
      id: "ep2-model",
      name: "EP2 model",
      endpointId: "ep2",
      modelName: "ep2-model",
      family: KEY_FAMILY,
    },
  ],
};

const opened: { readonly root: string; readonly app: App }[] = [];

afterEach(async () => {
  for (const one of opened.splice(0)) {
    await one.app.stop().catch(() => undefined);
    await rm(one.root, { recursive: true, force: true });
  }
});

function definitionOf(): Record<string, unknown> {
  return {
    version: 2,
    id: "default",
    name: "Model refresh testbed",
    messages: [{ role: "system", content: "You are the model-refresh testbed assistant." }],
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
  readonly workspaceId: string;

  readonly warnings: string[];

  readonly open: (modelId?: string) => Promise<{ readonly id: string; readonly live: Session }>;
}

async function bench(): Promise<Bench> {
  const root = await tempDir("agents-model-refresh-");
  const cwd = join(root, "project");
  await mkdir(cwd, { recursive: true });
  const paths = pathsUnder(root);
  await mkdir(paths.agentsDir, { recursive: true });
  await writeFile(join(paths.agentsDir, "default.json"), JSON.stringify(definitionOf()), "utf-8");

  let settingsText = JSON.stringify({ defaultModel: "ep-model" });
  const warnings: string[] = [];
  const deps: AppDeps = {
    store: new MemoryStore(),
    blobs: new MemoryBlobs(),
    settings: {
      read: async () => settingsText,
      write: async (text) => {
        settingsText = text;
      },
    },
    paths,
    seed: testSeed(),
    log: {
      warn: (line) => {
        warnings.push(line);
      },
      error: () => undefined,
    },
  };
  const app = new App(deps);
  opened.push({ root, app });
  seedCatalog(app, CONFIG);
  await app.settings.load();
  await app.config.reload();
  await app.definitions.load();
  const workspaceId = app.workspaces.ensure(cwd).id;
  return {
    app,
    paths,
    workspaceId,
    warnings,
    open: async (modelId) => {
      const row = app.sessions.create({
        workspaceId,
        agentId: "default",
        ...(modelId === undefined ? {} : { modelId }),
      });

      app.sessions.patch(row.id, { name: `会话 ${row.id}`, nameSource: "user" });
      return { id: row.id, live: await app.sessions.wake(row.id) };
    },
  };
}

function modelOf(live: Session): KeyModel {
  return live.agent.model as KeyModel;
}

function writeEndpointRow(app: App, id: string, change: Record<string, unknown>): void {
  const row = app.store.endpoints.get(id);
  if (row === undefined) throw new Error(`库里没有端点「${id}」`);
  app.store.endpoints.put({ ...row, ...change });
}

describe("改模型配置之后：内存跟上、活着的会话跟着换新模型", () => {
  it("① models.endpoints.update 写完库：app.config 立刻看得见新 key，不必等重启或 /reload", async () => {
    const { app } = await bench();
    expect(app.config.endpoint("ep")?.apiKey).toBe("key-1");

    await modelsController["models.endpoints.update"].call(
      { id: "ep", change: { apiKey: "key-1-new" } },
      { app },
    );
    expect(app.config.endpoint("ep")?.apiKey).toBe("key-1-new");

    const resolved = resolveModel(app, { sessionModelId: "ep-model" });
    expect((resolved.model as KeyModel).options.apiKey).toBe("key-1-new");

    writeEndpointRow(app, "ep", { apiKey: "key-written-by-hand" });
    await expect(
      modelsController["models.endpoints.update"].call(
        { id: "no-such-endpoint", change: { apiKey: "whatever" } },
        { app },
      ),
    ).rejects.toMatchObject({ code: "endpoint-missing" });
    expect(app.config.endpoint("ep")?.apiKey).toBe("key-1-new");
  }, 30_000);

  it("② 活着的会话：换上新解析的那一台（同一个 id），agent.params 一起换，不重建会话", async () => {
    const { app, workspaceId, open } = await bench();
    const { id, live } = await open();

    const otherCwd = join(app.paths.dataRoot, "other");
    await mkdir(otherCwd, { recursive: true });
    const otherWorkspace = app.workspaces.ensure(otherCwd).id;
    const other = app.sessions.create({
      workspaceId: otherWorkspace,
      agentId: "default",
    });
    app.sessions.patch(other.id, { name: "另一段", nameSource: "user" });
    const otherLive = await app.sessions.wake(other.id);
    const otherBefore = modelOf(otherLive);

    const before = modelOf(live);
    expect(before.options.apiKey).toBe("key-1");
    expect(live.agent.params).toEqual({ temperature: 0.2 });
    const rowsBefore = app.store.sessionMessages.listBySession(id).map((row) => row.id);

    await modelsController["models.endpoints.update"].call(
      { id: "ep", change: { apiKey: "key-1-new" } },
      { app },
    );

    const after = modelOf(live);
    expect(after).not.toBe(before);
    expect(after.id).toBe("ep-model");
    expect(after.options.apiKey).toBe("key-1-new");
    expect(live.agent.params).toEqual({ temperature: 0.2 });

    expect(await app.sessions.get(id)).toBe(live);
    expect(app.store.sessionMessages.listBySession(id).map((row) => row.id)).toEqual(rowsBefore);

    expect(modelOf(otherLive).options.apiKey).toBe("key-1-new");
    expect(modelOf(otherLive)).not.toBe(otherBefore);
    expect(workspaceId).not.toBe(otherWorkspace);
  }, 30_000);

  it("③ 只重读配置（config.reload）不动活着的会话：换得调 refreshModels", async () => {
    const { app, open } = await bench();
    const { live } = await open();
    const before = modelOf(live);

    writeEndpointRow(app, "ep", { apiKey: "key-from-db" });
    await app.config.reload();
    expect(app.config.endpoint("ep")?.apiKey).toBe("key-from-db");
    expect(modelOf(live)).toBe(before);
    expect(modelOf(live).options.apiKey).toBe("key-1");

    expect(await app.sessions.refreshModels()).toBe(1);
    expect(modelOf(live)).not.toBe(before);
    expect(modelOf(live).options.apiKey).toBe("key-from-db");
  }, 30_000);

  it("④ agent.params 跟着模型那一行的默认参数走，行上的思考档位照旧叠在上面", async () => {
    const { app, open } = await bench();
    const { id, live } = await open();
    app.sessions.patch(id, { thinkingLevel: "low" });
    expect(live.agent.params).toEqual({ temperature: 0.2 });

    await modelsController["models.text.update"].call(
      { id: "ep-model", change: { defaultParams: { temperature: 0.9 } } },
      { app },
    );
    expect(live.agent.params).toEqual({ temperature: 0.9, reasoningLevel: "low" });

    await modelsController["models.text.update"].call(
      { id: "ep-model", change: { defaultParams: { temperature: 0.05 } } },
      { app },
    );
    expect(live.agent.params).toEqual({ temperature: 0.05, reasoningLevel: "low" });
  }, 30_000);

  it("⑤ 解析不出来的那一段跳过、别的段不受影响；行上是 null（跟随默认）的不替人换一台", async () => {
    const { app, warnings, open } = await bench();
    const good = await open();
    const broken = await open("ep2-model");
    const followDefault = await open("ep2-model");
    const brokenBefore = modelOf(broken.live);
    const followBefore = modelOf(followDefault.live);

    app.store.models.delete("ep2-model");
    writeEndpointRow(app, "ep", { apiKey: "key-1-new" });

    const row = app.store.sessions.get(followDefault.id);
    if (row === undefined) throw new Error("会话行不见了");
    app.store.sessions.put({ ...row, modelId: null });
    await app.config.reload();

    expect(await app.sessions.refreshModels()).toBe(1);

    expect(modelOf(good.live).options.apiKey).toBe("key-1-new");

    expect(modelOf(broken.live)).toBe(brokenBefore);
    expect(modelOf(broken.live).options.apiKey).toBe("key-2-1");
    expect(warnings.some((line) => line.includes(broken.id))).toBe(true);

    expect(modelOf(followDefault.live)).toBe(followBefore);
    expect(modelOf(followDefault.live).options.id).toBe("ep2-model");
  }, 30_000);

  it("⑥ workspace.reload（/reload）：配置重读之后活着的会话也换上新模型", async () => {
    const { app, workspaceId, open } = await bench();
    const { live } = await open();
    const before = modelOf(live);
    expect(before.options.apiKey).toBe("key-1");

    writeEndpointRow(app, "ep", { apiKey: "key-after-reload" });

    await reloadWorkspace(app, workspaceId);

    expect(app.config.endpoint("ep")?.apiKey).toBe("key-after-reload");
    expect(modelOf(live)).not.toBe(before);
    expect(modelOf(live).options.apiKey).toBe("key-after-reload");
  }, 30_000);
});
