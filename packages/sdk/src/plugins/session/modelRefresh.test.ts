import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { AgentNS, Model } from "@ai-zen/agents-core";
import type { ChatRequest, ModelDeclaration } from "@ai-zen/agents-core";
import { afterEach, describe, expect, it } from "vitest";

import { App, type AppDeps, type Paths } from "../../app/App.js";
import type { EndpointModelOptions } from "../models/EndpointModel.js";
import { MODEL_FAMILIES } from "../models/registry.js";
import { resolveModel } from "../models/resolveModel.js";
import { MemoryBlobs } from "../memory-blobs/MemoryBlobs.js";
import { MemoryBlobsPlugin } from "../memory-blobs/index.js";
import { MemoryStore } from "../memory-store/MemoryStore.js";
import { MemoryStorePlugin } from "../memory-store/index.js";
import type { Session } from "./Session.js";
import { pathsUnder, seedCatalog, tempDir, testSeed, writeSettings } from "../../../test/bed.js";
import { writeModelsDocument } from "../models/file.js";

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
      base_url: "http://127.0.0.1:1/v1",
      api_key: "key-1",
      description: "",
    },
    {
      id: "ep2",
      name: "EP2",
      base_url: "http://127.0.0.1:2/v1",
      api_key: "key-2-1",
      description: "",
    },
  ],
  text_models: [
    {
      id: "ep-model",
      name: "EP model",
      endpoint_id: "ep",
      model_name: "ep-model",
      family: KEY_FAMILY,
      reasoning_levels: ["low", "high"],
      default_params: { temperature: 0.2 },
    },
    {
      id: "ep2-model",
      name: "EP2 model",
      endpoint_id: "ep2",
      model_name: "ep2-model",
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
  readonly workspace_id: string;

  readonly warnings: string[];

  readonly open: (model_id?: string) => Promise<{ readonly id: string; readonly live: Session }>;
}

async function bench(): Promise<Bench> {
  const root = await tempDir("agents-model-refresh-");
  const cwd = join(root, "project");
  await mkdir(cwd, { recursive: true });
  const paths = pathsUnder(root);
  await mkdir(paths.agentsDir, { recursive: true });
  await writeFile(join(paths.agentsDir, "default.json"), JSON.stringify(definitionOf()), "utf-8");

  await writeSettings(paths, JSON.stringify({ default_model: "ep-model" }));
  const warnings: string[] = [];
  const deps: AppDeps = {
    without: ["sqlite-store", "file-blobs"],
    paths,
    seed: testSeed(),
    log: {
      info: (line) => {
        warnings.push(line);
      },
      warn: (line) => {
        warnings.push(line);
      },
      error: () => undefined,
    },
  };
  const app = new App(deps);
  const store = new MemoryStore();
  app.use(new MemoryStorePlugin(store));
  app.use(new MemoryBlobsPlugin(new MemoryBlobs()));
  opened.push({ root, app });
  await seedCatalog(paths, CONFIG);
  await app.start();
  const workspace_id = (await app.workspaces.ensure(cwd)).id;
  return {
    app,
    paths,
    workspace_id,
    warnings,
    open: async (model_id) => {
      const row = await app.sessions.create({
        workspace_id,
        agent_id: "default",
        ...(model_id === undefined ? {} : { model_id }),
      });

      await app.sessions.patch(row.id, { name: `会话 ${row.id}`, name_source: "user" });
      return { id: row.id, live: await app.sessions.wake(row.id) };
    },
  };
}

function modelOf(live: Session): KeyModel {
  return live.agent.model as KeyModel;
}

async function writeEndpointRow(
  app: App,
  id: string,
  change: Record<string, unknown>,
): Promise<void> {
  const doc = JSON.parse(await readFile(app.paths.modelsFile, "utf-8")) as {
    endpoints?: Record<string, unknown>[];
    text_models?: Record<string, unknown>[];
    image_models?: Record<string, unknown>[];
  };
  const rows = doc.endpoints ?? [];
  const row = rows.find((one) => one.id === id);
  if (row === undefined) throw new Error(`models.json 里没有端点「${id}」`);
  await writeModelsDocument(app.paths.modelsFile, {
    endpoints: rows.map((one) => (one.id === id ? { ...one, ...change } : one)),
    text_models: doc.text_models ?? [],
    image_models: doc.image_models ?? [],
  });
}

describe("改模型配置之后：内存跟上、活着的会话跟着换新模型", () => {
  it("① models.endpoints.update 写完 models.json：app.models 立刻看得见新 key，不必等重启或 /reload", async () => {
    const { app } = await bench();
    expect(app.models.endpoint("ep")?.api_key).toBe("key-1");

    await app.models.updateEndpoint("ep", { api_key: "key-1-new" });
    expect(app.models.endpoint("ep")?.api_key).toBe("key-1-new");

    const resolved = resolveModel(app, { session_model_id: "ep-model" });
    expect((resolved.model as KeyModel).options.api_key).toBe("key-1-new");

    await writeEndpointRow(app, "ep", { api_key: "key-written-by-hand" });
    await expect(
      app.models.updateEndpoint("no-such-endpoint", { api_key: "whatever" }),
    ).rejects.toMatchObject({ code: "endpoint-missing" });
    expect(app.models.endpoint("ep")?.api_key).toBe("key-1-new");
  }, 30_000);

  it("② 活着的会话：换上新解析的那一台（同一个 id），agent.params 一起换，不重建会话", async () => {
    const { app, workspace_id, open } = await bench();
    const { id, live } = await open();

    const otherCwd = join(app.paths.dataRoot, "other");
    await mkdir(otherCwd, { recursive: true });
    const otherWorkspace = (await app.workspaces.ensure(otherCwd)).id;
    const other = await app.sessions.create({
      workspace_id: otherWorkspace,
      agent_id: "default",
    });
    await app.sessions.patch(other.id, { name: "另一段", name_source: "user" });
    const otherLive = await app.sessions.wake(other.id);
    const otherBefore = modelOf(otherLive);

    const before = modelOf(live);
    expect(before.options.api_key).toBe("key-1");
    expect(live.agent.params).toEqual({ temperature: 0.2 });
    const rowsBefore = (await app.store.sessionMessages.listBySession(id)).map((row) => row.id);

    await app.models.updateEndpoint("ep", { api_key: "key-1-new" });

    const after = modelOf(live);
    expect(after).not.toBe(before);
    expect(after.id).toBe("ep-model");
    expect(after.options.api_key).toBe("key-1-new");
    expect(live.agent.params).toEqual({ temperature: 0.2 });

    expect(await app.sessions.get(id)).toBe(live);
    expect((await app.store.sessionMessages.listBySession(id)).map((row) => row.id)).toEqual(
      rowsBefore,
    );

    expect(modelOf(otherLive).options.api_key).toBe("key-1-new");
    expect(modelOf(otherLive)).not.toBe(otherBefore);
    expect(workspace_id).not.toBe(otherWorkspace);
  }, 30_000);

  it("③ 只重读模型目录（models.reload）不动活着的会话：换得调 refreshModels", async () => {
    const { app, open } = await bench();
    const { live } = await open();
    const before = modelOf(live);

    await writeEndpointRow(app, "ep", { api_key: "key-from-db" });
    await app.models.reload();
    expect(app.models.endpoint("ep")?.api_key).toBe("key-from-db");
    expect(modelOf(live)).toBe(before);
    expect(modelOf(live).options.api_key).toBe("key-1");

    expect(await app.sessions.refreshModels()).toBe(1);
    expect(modelOf(live)).not.toBe(before);
    expect(modelOf(live).options.api_key).toBe("key-from-db");
  }, 30_000);

  it("④ agent.params 跟着模型那一行的默认参数走，行上的思考档位照旧叠在上面", async () => {
    const { app, open } = await bench();
    const { id, live } = await open();
    await app.sessions.patch(id, { reasoning_level: "low" });
    expect(live.agent.params).toEqual({ temperature: 0.2 });

    await app.models.updateTextModel("ep-model", { default_params: { temperature: 0.9 } });
    expect(live.agent.params).toEqual({ temperature: 0.9, reasoning_level: "low" });

    await app.models.updateTextModel("ep-model", { default_params: { temperature: 0.05 } });
    expect(live.agent.params).toEqual({ temperature: 0.05, reasoning_level: "low" });
  }, 30_000);

  it("⑤ 解析不出来的那一段跳过、别的段不受影响；行上是 null（跟随默认）的不替人换一台", async () => {
    const { app, warnings, open } = await bench();
    const good = await open();
    const broken = await open("ep2-model");
    const followDefault = await open("ep2-model");
    const brokenBefore = modelOf(broken.live);
    const followBefore = modelOf(followDefault.live);

    const doc = JSON.parse(await readFile(app.paths.modelsFile, "utf-8")) as {
      endpoints?: Record<string, unknown>[];
      text_models?: Record<string, unknown>[];
      image_models?: Record<string, unknown>[];
    };
    await writeModelsDocument(app.paths.modelsFile, {
      endpoints: (doc.endpoints ?? []).map((one) =>
        one.id === "ep" ? { ...one, api_key: "key-1-new" } : one,
      ),
      text_models: (doc.text_models ?? []).filter((one) => one.id !== "ep2-model"),
      image_models: doc.image_models ?? [],
    });

    const row = await app.store.sessions.get(followDefault.id);
    if (row === undefined) throw new Error("会话行不见了");
    await app.store.sessions.put({ ...row, model_id: null });
    await app.models.reload();

    expect(await app.sessions.refreshModels()).toBe(1);

    expect(modelOf(good.live).options.api_key).toBe("key-1-new");

    expect(modelOf(broken.live)).toBe(brokenBefore);
    expect(modelOf(broken.live).options.api_key).toBe("key-2-1");
    expect(warnings.some((line) => line.includes(broken.id))).toBe(true);

    expect(modelOf(followDefault.live)).toBe(followBefore);
    expect(modelOf(followDefault.live).options.id).toBe("ep2-model");
  }, 30_000);

  it("⑥ workspace.reload（/reload）：配置重读之后活着的会话也换上新模型", async () => {
    const { app, workspace_id, open } = await bench();
    const { live } = await open();
    const before = modelOf(live);
    expect(before.options.api_key).toBe("key-1");

    await writeEndpointRow(app, "ep", { api_key: "key-after-reload" });

    await app.workspaces.reload(workspace_id);

    expect(app.models.endpoint("ep")?.api_key).toBe("key-after-reload");
    expect(modelOf(live)).not.toBe(before);
    expect(modelOf(live).options.api_key).toBe("key-after-reload");
  }, 30_000);
});
