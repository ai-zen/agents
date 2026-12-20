/**
 * 改了模型配置之后：内存那份配置跟着变，已经醒着的会话也跟着换新模型（2026-12-20 的修）。
 *
 * 先说清原来错在哪儿：`models.*` 写完库不重读内存里的 `Config`（它只在启动与显式 `reload()` 时读库），
 * 已经醒着的会话还握着铸造那一刻那一台 `EndpointModel`（密钥 / 地址 / 请求头都捏在它自己身上）——
 * 于是改完钥匙只有重启才生效，老会话仍在用旧钥匙发请求。
 *
 * 六条判据，每一条对着一个会静默错掉的事：
 *
 * 1. `models.endpoints.update` 写完库，`app.config` 立刻看得见新 key（不必等重启或 `/reload`）；
 *    写失败的那一笔不重读（没写成的不算改过）；
 * 2. 已经醒着的会话换上新解析的那一台（同一个 id），`agent.model` 与 `agent.params` 一起换，
 *    而且**不重建会话**（还是同一个对象、历史一行不多不少），别的项目里活着的会话也一样换；
 * 3. 只重读配置（`config.reload()`）不会自己动活着的会话 —— 换模型是 `refreshModels` 那一手；
 * 4. `agent.params` 跟着模型那一行的默认参数走，行上的思考档位照旧叠在上面；
 * 5. 解析不出来的那一段跳过、别的段不受影响；行上是 `null`（跟随默认）的不替人换一台
 *    （换哪一台模型是 `setModel` 那一条）；
 * 6. `workspace.reload`（`/reload`）走同一条：配置重读之后活着的会话也换上新模型。
 *
 * 台面是真的 `App`（真装配、真 `Sessions`、真 `models.*` 过程），替身只有模型那一族：进程内的一台
 * （把造它时收到的 `apiKey` / `baseUrl` 记下来，`run` 直接回一句）。
 */
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { AgentNS, Model } from "@ai-zen/agents-core";
import type { ChatRequest, ModelDeclaration } from "@ai-zen/agents-core";
import { afterEach, describe, expect, it } from "vitest";

import { App, type AppDeps, type Paths } from "../../app/App.js";
import { coreHandlers } from "../../link/coreProcedures.js";
import type { EndpointModelOptions } from "../models/EndpointModel.js";
import { MODEL_FAMILIES } from "../models/registry.js";
import { resolveModel } from "../models/resolveModel.js";
import { MemoryBlobs } from "../../store/MemoryBlobs.js";
import { MemoryStore } from "../../store/MemoryStore.js";
import type { Session } from "./Session.js";
import { pathsUnder, seedCatalog, tempDir, testSeed } from "../../../test/bed.js";
import { reloadWorkspace } from "../workspace/reload.js";

/** 一台进程内的模型：把造它时的 `options` 记下来（`apiKey` / `baseUrl` 都在里面），`run` 回一句 */
class KeyModel extends Model<{ signal?: AbortSignal; onopen?: () => void }> {
  readonly declaration: ModelDeclaration = { input: ["text"], tools: true };

  constructor(readonly options: EndpointModelOptions) {
    super();
  }

  /** 模型 id 跟着配置那一条（这一族有两台模型，不写死一个数） */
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

  // `run` 整段覆盖了，下面几格永远不会被调到 —— 交回一句说清的话，而不是空实现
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

/** 用例登记的那一族（`models[].family` 指到这里） */
const KEY_FAMILY = "test-model-refresh";
MODEL_FAMILIES[KEY_FAMILY] = KeyModel;

/** 两份端点到两条模型：一条是全局默认（`ep` / `ep-model`），另一条给「别的段」用 */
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

/** 这一份用例起过的那几台：`afterEach` 逐个收干净 */
const opened: { readonly root: string; readonly app: App }[] = [];

afterEach(async () => {
  for (const one of opened.splice(0)) {
    await one.app.stop().catch(() => undefined);
    await rm(one.root, { recursive: true, force: true });
  }
});

/** 一条定义文档：放行全部工具（这几条判的是模型那一格，工具照常装） */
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
  /** 日志里记下的那几行（看「跳过」那一句） */
  readonly warnings: string[];
  /** 建一段人开的会话并唤醒它；`modelId` 给了就是这一段自己的模型覆盖 */
  readonly open: (modelId?: string) => Promise<{ readonly id: string; readonly live: Session }>;
}

/** 一份台面：临时数据根 + 一条定义 + 两份端点两条模型（库里，用户那几条） */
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
      // 名字自己起：自动起名会在这一批跑完之后另发一次请求
      app.sessions.patch(row.id, { name: `会话 ${row.id}`, nameSource: "user" });
      return { id: row.id, live: await app.sessions.wake(row.id) };
    },
  };
}

/** 执行体此刻握着的那台模型（用例里的模型都是 {@link KeyModel} 那一族造的） */
function modelOf(live: Session): KeyModel {
  return live.agent.model as KeyModel;
}

/** 直接把库里的端点那一行改掉（不走 `models.*` 过程：那一条自己会重读配置） */
function writeEndpointRow(app: App, id: string, change: Record<string, unknown>): void {
  const row = app.store.endpoints.get(id);
  if (row === undefined) throw new Error(`库里没有端点「${id}」`);
  app.store.endpoints.put({ ...row, ...change });
}

describe("改模型配置之后：内存跟上、活着的会话跟着换新模型", () => {
  it("① models.endpoints.update 写完库：app.config 立刻看得见新 key，不必等重启或 /reload", async () => {
    const { app } = await bench();
    expect(app.config.endpoint("ep")?.apiKey).toBe("key-1");

    await coreHandlers(app)["models.endpoints.update"](
      { id: "ep", change: { apiKey: "key-1-new" } },
      { app },
    );
    expect(app.config.endpoint("ep")?.apiKey).toBe("key-1-new");
    // 解析出来的那一台也已经是新的（唤醒看到的模型按内存里那份配置造）
    const resolved = resolveModel(app, { sessionModelId: "ep-model" });
    expect((resolved.model as KeyModel).options.apiKey).toBe("key-1-new");

    // 写失败那一笔不重读：库里被手改了、配置仍是旧的那一份，此时一次写不成的调用不该把配置换成库里那份
    writeEndpointRow(app, "ep", { apiKey: "key-written-by-hand" });
    await expect(
      coreHandlers(app)["models.endpoints.update"](
        { id: "no-such-endpoint", change: { apiKey: "whatever" } },
        { app },
      ),
    ).rejects.toMatchObject({ code: "endpoint-missing" });
    expect(app.config.endpoint("ep")?.apiKey).toBe("key-1-new");
  }, 30_000);

  it("② 活着的会话：换上新解析的那一台（同一个 id），agent.params 一起换，不重建会话", async () => {
    const { app, workspaceId, open } = await bench();
    const { id, live } = await open();
    // 另一个项目里也醒着一段：配置是数据根一份，它也要跟着换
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

    await coreHandlers(app)["models.endpoints.update"](
      { id: "ep", change: { apiKey: "key-1-new" } },
      { app },
    );

    const after = modelOf(live);
    expect(after).not.toBe(before);
    expect(after.id).toBe("ep-model");
    expect(after.options.apiKey).toBe("key-1-new");
    expect(live.agent.params).toEqual({ temperature: 0.2 });
    // 不重建：还是同一个会话对象、同一个执行体身量、历史一行没动
    expect(await app.sessions.get(id)).toBe(live);
    expect(app.store.sessionMessages.listBySession(id).map((row) => row.id)).toEqual(rowsBefore);
    // 另一个项目里那一段也换了
    expect(modelOf(otherLive).options.apiKey).toBe("key-1-new");
    expect(modelOf(otherLive)).not.toBe(otherBefore);
    expect(workspaceId).not.toBe(otherWorkspace);
  }, 30_000);

  it("③ 只重读配置（config.reload）不动活着的会话：换得调 refreshModels", async () => {
    const { app, open } = await bench();
    const { live } = await open();
    const before = modelOf(live);

    // 库里那份变了、配置也重读了，但没人叫 refreshModels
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

    await coreHandlers(app)["models.text.update"](
      { id: "ep-model", change: { defaultParams: { temperature: 0.9 } } },
      { app },
    );
    expect(live.agent.params).toEqual({ temperature: 0.9, reasoningLevel: "low" });

    await coreHandlers(app)["models.text.update"](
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

    // 那条模型从配置里没了（手删库），另一个端点的钥匙换了：只重读配置，再调一次刷新
    app.store.models.delete("ep2-model");
    writeEndpointRow(app, "ep", { apiKey: "key-1-new" });
    // 这一段的行上那一格写成 null（跟随默认）：它此刻握着的是 ep2-model，刷新不该替它换成默认那一台
    const row = app.store.sessions.get(followDefault.id);
    if (row === undefined) throw new Error("会话行不见了");
    app.store.sessions.put({ ...row, modelId: null });
    await app.config.reload();

    expect(await app.sessions.refreshModels()).toBe(1);

    // 成功的那段换了
    expect(modelOf(good.live).options.apiKey).toBe("key-1-new");
    // 解析不出来的那段按原样留着（自己那台模型仍在），日志里有一句点名它
    expect(modelOf(broken.live)).toBe(brokenBefore);
    expect(modelOf(broken.live).options.apiKey).toBe("key-2-1");
    expect(warnings.some((line) => line.includes(broken.id))).toBe(true);
    // 行上 null 的那段没被换成默认那一台
    expect(modelOf(followDefault.live)).toBe(followBefore);
    expect(modelOf(followDefault.live).options.id).toBe("ep2-model");
  }, 30_000);

  it("⑥ workspace.reload（/reload）：配置重读之后活着的会话也换上新模型", async () => {
    const { app, workspaceId, open } = await bench();
    const { live } = await open();
    const before = modelOf(live);
    expect(before.options.apiKey).toBe("key-1");

    // 库里那一行被改了（没走 models.* 过程）：只有 reload 那一趟会把它读进内存
    writeEndpointRow(app, "ep", { apiKey: "key-after-reload" });

    await reloadWorkspace(app, workspaceId);

    expect(app.config.endpoint("ep")?.apiKey).toBe("key-after-reload");
    expect(modelOf(live)).not.toBe(before);
    expect(modelOf(live).options.apiKey).toBe("key-after-reload");
  }, 30_000);
});
