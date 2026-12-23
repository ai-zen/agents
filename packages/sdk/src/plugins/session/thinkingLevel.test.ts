import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { AgentNS, Model } from "@ai-zen/agents-core";
import type { ChatParams, ChatRequest, ModelDeclaration } from "@ai-zen/agents-core";
import { afterEach, describe, expect, it } from "vitest";

import { App, type Paths } from "../../app/App.js";
import type { EndpointModelOptions } from "../models/EndpointModel.js";
import { MODEL_FAMILIES } from "../models/registry.js";
import { resolveModel } from "../models/resolveModel.js";
import { MemoryBlobs } from "../memory-blobs/MemoryBlobs.js";
import { MemoryBlobsPlugin } from "../memory-blobs/index.js";
import { MemoryStore } from "../memory-store/MemoryStore.js";
import { MemoryStorePlugin } from "../memory-store/index.js";
import { pathsUnder, seedCatalog, tempDir, testSeed, writeSettings } from "../../../test/bed.js";
import type { Session } from "./Session.js";

const seen: ChatParams[] = [];

class ThinkModel extends Model<{ signal?: AbortSignal; onopen?: () => void }> {
  readonly id = "ep-model";
  readonly declaration: ModelDeclaration = {
    input: ["text"],
    tools: true,
    reasoning: { levels: ["off", "low", "medium", "high", "max"] },
  };

  constructor(readonly options: EndpointModelOptions) {
    super();
  }

  async *run(
    request: ChatRequest,
    init?: { signal?: AbortSignal; onopen?: () => void },
  ): AsyncIterable<AgentNS.Delta> {
    init?.onopen?.();
    seen.push(request.params);
    yield { content: "好的" };
  }

  protected formatBody(): unknown {
    throw new Error("ThinkModel 覆盖了 run，formatBody 不该被调到");
  }
  protected async post(): Promise<AsyncIterable<unknown>> {
    throw new Error("ThinkModel 覆盖了 run，post 不该被调到");
  }
  protected async *formatStream(): AsyncIterable<AgentNS.Delta> {
    throw new Error("ThinkModel 覆盖了 run，formatStream 不该被调到");
  }
  protected formatError(error: unknown): never {
    throw error;
  }
}

const THINK_FAMILY = "test-thinking-level";
MODEL_FAMILIES[THINK_FAMILY] = ThinkModel;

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
  ],
  models: [
    {
      id: "ep-model",
      name: "EP model",
      endpointId: "ep",
      modelName: "ep-model",
      family: THINK_FAMILY,
      reasoningLevels: ["off", "low", "medium", "high", "max"],
      defaultParams: { temperature: 0.2, reasoningLevel: "low" },
    },
  ],
};

const opened: { readonly root: string; readonly app: App }[] = [];

afterEach(async () => {
  seen.length = 0;
  for (const one of opened.splice(0)) {
    await one.app.sessions.closeAll().catch(() => undefined);
    await rm(one.root, { recursive: true, force: true });
  }
});

function definitionOf(id: string, modelParams?: Record<string, unknown>): Record<string, unknown> {
  return {
    version: 2,
    id,
    name: `定义 ${id}`,
    modelId: "ep-model",
    messages: [{ role: "system", content: `You are ${id}.` }],
    ...(modelParams === undefined ? {} : { modelParams }),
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
  readonly cwd: string;
  readonly workspaceId: string;
  readonly warnings: string[];
  readonly writeDefinition: (id: string, document: Record<string, unknown>) => Promise<void>;
  readonly open: (agentId: string) => Promise<{ readonly id: string; readonly live: Session }>;
}

async function bench(): Promise<Bench> {
  const root = await tempDir("agents-thinking-level-");
  const cwd = join(root, "project");
  await mkdir(cwd, { recursive: true });
  const paths = pathsUnder(root);
  await mkdir(paths.agentsDir, { recursive: true });
  await writeFile(
    join(paths.agentsDir, "default.json"),
    JSON.stringify(definitionOf("default", { reasoningLevel: "high" })),
    "utf-8",
  );
  await writeFile(
    join(paths.agentsDir, "plain.json"),
    JSON.stringify(definitionOf("plain")),
    "utf-8",
  );
  await writeSettings(paths, JSON.stringify({ defaultModel: "ep-model" }));

  const warnings: string[] = [];
  const app = new App({
    without: ["sqlite-store", "file-blobs"],
    paths,
    seed: testSeed(),
    log: {
      info: (line) => warnings.push(line),
      warn: (line) => warnings.push(line),
      error: (line) => warnings.push(line),
    },
  });
  const store = new MemoryStore();
  app.use(new MemoryStorePlugin(store));
  app.use(new MemoryBlobsPlugin(new MemoryBlobs()));
  opened.push({ root, app });
  seedCatalog(store, CONFIG);
  await app.start();
  const workspaceId = app.workspaces.ensure(cwd).id;
  return {
    app,
    paths,
    cwd,
    workspaceId,
    warnings,
    writeDefinition: async (id, document) => {
      await writeFile(join(paths.agentsDir, `${id}.json`), JSON.stringify(document), "utf-8");
    },
    open: async (agentId) => {
      const row = app.sessions.create({ workspaceId, agentId });
      app.sessions.patch(row.id, { name: `会话 ${row.id}`, nameSource: "user" });
      return { id: row.id, live: await app.sessions.wake(row.id) };
    },
  };
}

describe("助手定义的 modelParams.reasoningLevel", () => {
  it("写入校验：modelParams 必须是对象，reasoningLevel 必须是内核接受的档位", async () => {
    const { app } = await bench();

    await expect(app.definitions.update("plain", { modelParams: "high" })).rejects.toMatchObject({
      code: "agent-model-params-invalid",
    });
    await expect(app.definitions.update("plain", { modelParams: null })).rejects.toMatchObject({
      code: "agent-model-params-invalid",
    });
    await expect(
      app.definitions.update("plain", { modelParams: { reasoningLevel: "turbo" } }),
    ).rejects.toMatchObject({ code: "agent-model-params-invalid" });
    await expect(
      app.definitions.update("plain", { modelParams: { reasoningLevel: 3 } }),
    ).rejects.toMatchObject({ code: "agent-model-params-invalid" });

    const updated = await app.definitions.update("plain", {
      modelParams: { reasoningLevel: "max" },
    });
    expect(updated.modelParams).toEqual({ reasoningLevel: "max" });
    expect(app.definitions.get("plain")?.modelParams.reasoningLevel).toBe("max");
  });

  it("读取时未知的 modelParams 键按未知字段告警", async () => {
    const { app, paths, writeDefinition, warnings } = await bench();
    await writeDefinition(
      "default",
      definitionOf("default", { reasoningLevel: "high", smokeNote: 1 }),
    );
    await app.definitions.load();

    expect(app.definitions.get("default")?.modelParams.reasoningLevel).toBe("high");
    expect(warnings).toContain(
      `Cannot read modelParams.smokeNote of "${join(paths.agentsDir, "default.json")}": unknown field, ignored`,
    );
  });

  it("resolvedModel 的优先级：会话 thinkingLevel > 助手定义 modelParams.reasoningLevel > 模型 defaultParams.reasoningLevel", async () => {
    const { app } = await bench();

    const fromDefinition = resolveModel(app, { agentId: "default" });
    expect(fromDefinition.params).toEqual({ temperature: 0.2, reasoningLevel: "high" });

    const fromSession = resolveModel(app, {
      agentId: "default",
      sessionThinkingLevel: "medium",
    });
    expect(fromSession.params).toEqual({ temperature: 0.2, reasoningLevel: "medium" });

    const fromModel = resolveModel(app, { agentId: "plain" });
    expect(fromModel.params).toEqual({ temperature: 0.2, reasoningLevel: "low" });
  });

  it("bootstrap / setModel / refreshModels：会话级档位覆盖定义，清空会话档位回退定义，定义更新后刷新跟随", async () => {
    const { app, writeDefinition, open } = await bench();
    const { id, live } = await open("default");
    expect(live.agent.params).toEqual({ temperature: 0.2, reasoningLevel: "high" });

    await app.sessions.setModel(id, { thinkingLevel: "medium" });
    expect(live.agent.params).toEqual({ temperature: 0.2, reasoningLevel: "medium" });

    await app.sessions.setModel(id, { thinkingLevel: null });
    expect(live.agent.params).toEqual({ temperature: 0.2, reasoningLevel: "high" });

    await writeDefinition("default", definitionOf("default", { reasoningLevel: "max" }));
    await app.definitions.load();
    expect(await app.sessions.refreshModels()).toBe(1);
    expect(live.agent.params).toEqual({ temperature: 0.2, reasoningLevel: "max" });

    await app.sessions.setModel(id, { thinkingLevel: "medium" });
    expect(await app.sessions.refreshModels()).toBe(1);
    expect(live.agent.params).toEqual({ temperature: 0.2, reasoningLevel: "medium" });

    const plain = await open("plain");
    expect(plain.live.agent.params).toEqual({ temperature: 0.2, reasoningLevel: "low" });
  });

  it("runOneShot 也按助手定义的默认思考档位发送", async () => {
    const { app, cwd } = await bench();

    await app.sessions.runOneShot({ cwd, agentId: "default", content: "说一句" });
    expect(seen.at(-1)).toEqual({ temperature: 0.2, reasoningLevel: "high" });

    await app.sessions.runOneShot({ cwd, agentId: "plain", content: "说一句" });
    expect(seen.at(-1)).toEqual({ temperature: 0.2, reasoningLevel: "low" });
  });
});
