/**
 * 配置面的读与改（`config.json` 与思考档位表那一半）。
 *
 * 这一份验的是那三条判据落到代码上的样子：
 *
 * 1. 删之前说清还有谁指它：删端点时还挂着模型 → `conflict`，并说清是哪几个；
 * 2. 没改就不写盘：合出来与当前逐字一样 → 文件一个字都不动（这一条断言的是文件的
 *    修改时间没变，见那一条用例的注释）；
 * 3. 非法值被拒且改动留住：形状不对的档位补丁、指不到东西的默认项都被拒，磁盘那份不变。
 *
 * 另外两条是同一条判据的另一半：删图片模型时默认项要改指（不然默认项指着一条不在的），
 * 改中断策略时活着的 Agent 要当场按新的走（不然「下一句话就按新的来」只在文件层面成立）。
 *
 * 语言也是全局那几格之一（`setGlobal` 是它的写口，不另开一条 procedure）：写完宿主那份语言当场
 * 跟着变（`t` 在调用那一刻现读，不重建任何 Agent），非法值在边界上被拒、文件一个字都不动。
 * 自动命名开关同走这一条：它是配置项，写成非布尔值同样在边界上被拒。
 *
 * 落盘全用真的：临时目录 + 真的 `ConfigManager`（打桩磁盘只会验到桩）。只有 Agent 那一条给
 * `runtime` / `workspaces` / `sessions` 替身 —— 造一个真的运行时得先有一个能出网的模型，
 * 而那条用例问的是「哪几格被赋了新值」。
 */

import { statSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import type {
  AgentRuntime,
  AppConfig,
  EndpointDefinition,
  ImageModelDefinition,
  ModelDefinition,
} from "@ai-zen/agents-sdk";
import { ConfigManager, DEFAULT_APP_CONFIG } from "@ai-zen/agents-sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createBus } from "../../infra/bus.js";
import { HostError } from "../../infra/errors.js";
import { configRouter } from "../api/config.js";
import type { HostApiDeps } from "../api/deps.js";
import { createTrpc } from "../api/trpc.js";
import { createTranslator } from "../i18n/index.js";
import type { AgentDefinitionService } from "./agents.js";
import { EndpointService } from "./endpoints.js";
import type { ConfigEvent } from "./events.js";
import { GeneralConfig } from "./general.js";
import { ImageModelService } from "./imageModels.js";
import { ModelService } from "./models.js";
import type { SessionService } from "../session/service.js";
import type { WorkspaceService } from "../workspace/service.js";

let dir: string;
let configPath: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "ai-zen-host-config-edit-"));
  configPath = join(dir, "config.json");
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function endpoint(id: string): EndpointDefinition {
  return { id, name: id, baseUrl: `https://${id}.example/v1`, apiKey: "" };
}

function model(id: string, endpointId: string): ModelDefinition {
  return {
    id,
    name: id,
    endpointId,
    family: "deepseek-chat",
  };
}

function imageModel(id: string, endpointId: string): ImageModelDefinition {
  return { id, name: id, endpointId, modelName: id };
}

/**
 * 起手那一份：两个端点，`ep-a` 上挂两个模型（第二个是「同端点的下一条」），`ep-b` 上挂一个
 * —— 改指那几条用例全靠这个布局才验得出「不跨端点」。
 */
const CONFIG: AppConfig = {
  endpoints: [endpoint("ep-a"), endpoint("ep-b")],
  models: [model("m-a1", "ep-a"), model("m-a2", "ep-a"), model("m-b1", "ep-b")],
  imageModels: [
    imageModel("img-a1", "ep-a"),
    imageModel("img-a2", "ep-a"),
    imageModel("img-b1", "ep-b"),
  ],
  defaultAgent: "default",
  defaultModel: "m-a1",
  defaultMigrationModel: "m-b1",
  defaultImageModel: "img-a1",
  namingModel: "m-a1",
  maxToolOutput: 32_768,
  abortedMessageStrategy: "keep",
  abortedToolRoundStrategy: "fill",
};

/** 一段活着的 Agent 只需要这两格 —— 这条路上会去赋的就是它们 */
interface FakeAgent {
  abortedMessageStrategy?: string;
  abortedToolRoundStrategy?: string;
}

interface HostOptions {
  /** 起手写到磁盘上的那一份，缺省 {@link CONFIG} */
  readonly config?: AppConfig;
  /** 项目与它名下的会话（`workspaces.list` / `sessions.list` 返回的东西） */
  readonly liveSessions?: string[];
  /** 谁活着：会话 id → Agent。不在表里的那一段就是「没有 Agent」 */
  readonly agents?: Map<string, FakeAgent>;
}

/**
 * 一个真磁盘 + 真的 `ConfigManager` + 四个写口，加一个只挂了 `config` 的 router。
 *
 * `definitions` / `workspaces` / `sessions` / `runtime` 是替身：这几条用例问的是「文件里落了
 * 什么、内存那份是什么、Agent 上被赋了什么」，造真的那几个只会让人以为它们也在被验。
 */
async function newHost(options: HostOptions = {}) {
  await writeFile(configPath, JSON.stringify(options.config ?? CONFIG, null, 2), "utf-8");

  const t = createTranslator(() => "zh");
  const configEvents: ConfigEvent[] = [];
  const events = createBus<ConfigEvent>();
  events.subscribe((event) => configEvents.push(event));

  const manager = new ConfigManager(configPath);
  const config = new GeneralConfig({
    config: manager,
    current: await manager.read(),
    events,
  });

  const agents = options.agents ?? new Map<string, FakeAgent>();
  const sessionIds = options.liveSessions ?? [];

  const deps = {
    config,
    endpoints: new EndpointService({ general: config, t }),
    models: new ModelService({ general: config, t }),
    imageModels: new ImageModelService({ general: config, t }),
    definitions: { list: async () => [{ id: "default" }] } as unknown as AgentDefinitionService,
    workspaces: {
      list: () => (sessionIds.length === 0 ? [] : [{ id: "ws-1" }]),
    } as unknown as WorkspaceService,
    sessions: {
      list: (workspaceId: string) =>
        workspaceId === "ws-1" ? sessionIds.map((id) => ({ id })) : [],
    } as unknown as SessionService,
    runtime: {
      get: (sessionId: string) => agents.get(sessionId),
    } as unknown as AgentRuntime,
    t,
  } as unknown as HostApiDeps;

  const api = createTrpc(t);
  const router = api.router({ config: configRouter(deps, api) });

  return {
    deps,
    caller: router.createCaller({}),
    configEvents,
    agents,
  };
}

type Host = Awaited<ReturnType<typeof newHost>>;

/**
 * 这一次调用抛出的是哪个 `HostError`。tRPC 把 resolver 抛出的原始错误放在 `cause` 里（出网那
 * 一层换成 tRPC 自己的码），所以码要从 `cause` 上读。
 */
async function hostErrorOf(call: Promise<unknown>): Promise<HostError> {
  try {
    await call;
  } catch (error) {
    const cause = (error as { cause?: unknown }).cause;
    if (cause instanceof HostError) return cause;
    throw error;
  }
  throw new Error("这一次调用没有抛错");
}

/** 磁盘上那份 `config.json` 读回来的样子（每次都新开一个 `ConfigManager`：它不留缓存） */
async function onDisk(): Promise<AppConfig> {
  return new ConfigManager(configPath).read();
}

describe("配置面：端点", () => {
  it("删端点时先看还有谁挂着：conflict 里说清是哪几个模型（图片模型也算），处理掉才删得掉", async () => {
    const host = await newHost();

    const refused = await hostErrorOf(host.caller.config.endpoints.delete({ id: "ep-a" }));

    expect(refused.code).toBe("conflict");
    // 客户端据此告诉用户「先处理这两个」—— 列表要给全，只说「有模型在用」等于让人自己去翻
    expect(refused.details).toEqual({
      entity: "endpoint",
      endpointId: "ep-a",
      models: ["m-a1", "m-a2"],
      // 图模也挂在端点 id 上：只报模型的话，删完就留下一条指不到端点的图模
      imageModels: ["img-a1", "img-a2"],
    });
    expect(refused.message).toContain("m-a1");
    expect(refused.message).toContain("img-a1");
    // 拒绝就是拒绝：文件里的端点还在，模型一个都没被改指（跨端点改指等于换一家服务商）
    expect((await onDisk()).endpoints.map((item) => item.id)).toEqual(["ep-a", "ep-b"]);
    expect((await onDisk()).models.map((item) => item.endpointId)).toEqual([
      "ep-a",
      "ep-a",
      "ep-b",
    ]);

    await host.caller.config.models.delete({ id: "m-a1" });
    await host.caller.config.models.delete({ id: "m-a2" });
    await host.caller.config.imageModels.delete({ id: "img-a1" });
    await host.caller.config.imageModels.delete({ id: "img-a2" });
    const { config } = await host.caller.config.endpoints.delete({ id: "ep-a" });

    expect(config.endpoints.map((item) => item.id)).toEqual(["ep-b"]);
    expect((await onDisk()).endpoints.map((item) => item.id)).toEqual(["ep-b"]);
  });

  it("端点增改：id 重名是 conflict，改不存在的 id 是 not_found", async () => {
    const host = await newHost();

    await host.caller.config.endpoints.create({ endpoint: endpoint("ep-c") });
    expect((await onDisk()).endpoints.map((item) => item.id)).toContain("ep-c");

    const duplicate = await hostErrorOf(
      host.caller.config.endpoints.create({ endpoint: endpoint("ep-c") }),
    );
    expect(duplicate.code).toBe("conflict");
    expect(duplicate.details).toEqual({ entity: "endpoint", endpointId: "ep-c" });

    const { config } = await host.caller.config.endpoints.update({
      id: "ep-b",
      change: { name: "改过的名字" },
    });
    expect(config.endpoints.find((item) => item.id === "ep-b")?.name).toBe("改过的名字");
    // 改的是名字，id 不动：模型引用端点用的就是它
    expect(
      config.models.every((item) => item.endpointId === "ep-b" || item.endpointId === "ep-a"),
    ).toBe(true);

    const missing = await hostErrorOf(
      host.caller.config.endpoints.update({ id: "ep-nowhere", change: { name: "x" } }),
    );
    expect(missing.code).toBe("not_found");
  });
  /**
   * 「第一次配密钥」顺带定全局默认模型（`EndpointService.firstKeyDefaultModel`）。
   *
   * 三条：带密钥且还没有默认模型 → 设成这家端点的首要模型；已经有默认模型 → 一个字不动；
   * 只改名字（不带密钥）→ 也不算配好了钥匙。
   */
  it("第一次写密钥：把这家端点的首要模型设成全局默认；已有默认模型的不动", async () => {
    // 还没有全局默认模型，ep-b 的那条模型标成首要（一个端点最多一条，见 `normalize`）
    const bare: AppConfig = {
      ...CONFIG,
      defaultModel: undefined,
      models: CONFIG.models.map((item) => (item.id === "m-b1" ? { ...item, primary: true } : item)),
    };
    const host = await newHost({ config: bare });

    const first = await host.caller.config.endpoints.update({
      id: "ep-b",
      change: { apiKey: "sk-b" },
    });
    expect(first.config.defaultModel).toBe("m-b1");
    expect((await onDisk()).defaultModel).toBe("m-b1");

    // 已经有默认模型：配第二家的密钥不该把它换掉
    const second = await host.caller.config.endpoints.update({
      id: "ep-a",
      change: { apiKey: "sk-a" },
    });
    expect(second.config.defaultModel).toBe("m-b1");

    // 不带密钥的改动不算「配好了钥匙」
    const untouched = await newHost({ config: bare });
    const renamed = await untouched.caller.config.endpoints.update({
      id: "ep-b",
      change: { name: "只改名字" },
    });
    expect(renamed.config.defaultModel).toBeUndefined();
  });
});

describe("配置面：图片模型", () => {
  it("删图片模型时默认项改指到同端点的下一条，同端点没有就清空", async () => {
    const host = await newHost();

    const afterFirst = await host.caller.config.imageModels.delete({ id: "img-a1" });

    // 同端点还剩 img-a2：默认项跟着它
    expect(afterFirst.config.defaultImageModel).toBe("img-a2");
    expect((await onDisk()).defaultImageModel).toBe("img-a2");

    const afterSecond = await host.caller.config.imageModels.delete({ id: "img-a2" });

    // 同端点一条都不剩了：清空，而不是跨到 ep-b 上那条 img-b1
    expect(afterSecond.config.defaultImageModel).toBeUndefined();
    expect(afterSecond.config.imageModels?.map((item) => item.id)).toEqual(["img-b1"]);
    // `undefined` 那一格在文件里就是不出现
    expect("defaultImageModel" in (await onDisk())).toBe(false);
  });
});

describe("配置面：没改就不写盘", () => {
  it("写回与当前一样的值：文件的修改时间不变、不发事件、内存那份原样返回", async () => {
    const host = await newHost();
    const before = statSync(configPath).mtimeMs;
    const beforeEvents = host.configEvents.length;
    const beforeConfig = host.deps.config.read();
    // 修改时间可能粗到一毫秒：先把它推开一点。真写了盘的话，新时间一定比这个基准新
    await sleep(20);

    // `setGlobal` 走的就是 `GeneralConfig.patch`：合出来的那份与当前逐字一样
    const { config } = await host.caller.config.update({
      maxToolOutput: host.deps.config.read().maxToolOutput,
    });

    // 断言的是文件没被重写（不是内容一样 —— 内容当然一样）：mtime 只在写的那一刻变
    expect(statSync(configPath).mtimeMs).toBe(before);
    // 「原样返回」是同一个对象：客户端拿到的那一份不必再叠补丁
    expect(config).toBe(beforeConfig);
    expect(host.configEvents.length).toBe(beforeEvents);
  });

  it("删掉一条再改回去之间，真改的那一次还是会写盘（这条用例证明上一条的 mtime 断言不是永真）", async () => {
    const host = await newHost();
    const before = statSync(configPath).mtimeMs;
    await sleep(20);

    await host.caller.config.update({ maxToolOutput: 1_000 });

    expect(statSync(configPath).mtimeMs).not.toBe(before);
    expect((await onDisk()).maxToolOutput).toBe(1_000);
  });
});

describe("配置面：读", () => {
  it("一次取回整份配置", async () => {
    const host = await newHost();

    const got = await host.caller.config.get();

    expect(got.config.endpoints.map((item) => item.id)).toEqual(["ep-a", "ep-b"]);
    expect(got.config.defaultImageModel).toBe("img-a1");
  });
});

describe("配置面：语言", () => {
  /**
   * 语言是宿主的全局那一格，写口就是 `config.update`（不另开一条 procedure）。写完的即时效果
   * 不靠重建任何 Agent：宿主那份 `t` 是 `createTranslator(() => general.language())`，调用那一刻
   * 现读，所以下一次渲染就是新语言 —— 这里用同一个造法造一个 `t`，验证的正是那条现读的线。
   *
   * 起手那份配置不写 `language`（缺省按 `en`），写完读回 `zh`：两个方向都验到了。
   */
  it("写 language 之后读回来是新的，宿主那份语言当场跟着变", async () => {
    const host = await newHost();
    const t = createTranslator(() => host.deps.config.language());
    expect(t("交接失败：{reason}", { reason: "x" })).toBe("Handoff failed: x");

    const { config } = await host.caller.config.update({ language: "zh" });

    expect(config.language).toBe("zh");
    // 读口看到的是改完之后那一份：客户端不必自己把补丁叠到手里那份快照上
    expect((await host.caller.config.get()).config.language).toBe("zh");
    // 宿主那份语言跟着变，且不需要重建任何 Agent
    expect(host.deps.config.language()).toBe("zh");
    expect((await onDisk()).language).toBe("zh");
    // 同一刻产生的下一句就是新语言：语言不是造 `t` 那一刻的快照
    expect(t("交接失败：{reason}", { reason: "x" })).toBe("交接失败：x");
  });

  /**
   * 非法值在边界上被拒（而不是写进文件之后由 `normalizeConfig` 静默修）：静默修的话界面上写着
   * 「已保存」，而宿主照旧回落成 `en`。
   */
  it("language 给了 `en` / `zh` 之外的值：边界上拒掉，文件一个字都不动", async () => {
    const host = await newHost();
    const beforeText = await readFile(configPath, "utf-8");

    await expect(
      host.caller.config.update({ language: "fr" as unknown as "en" }),
    ).rejects.toThrow();

    expect(await readFile(configPath, "utf-8")).toBe(beforeText);
    // 内存那一份也没动：拒的是这一次调用，不是「不让改语言」
    expect(host.deps.config.language()).toBe("en");
    // 合法的值照样写得进去
    const { config } = await host.caller.config.update({ language: "zh" });
    expect(config.language).toBe("zh");
  });
});

describe("配置面：自动命名开关", () => {
  /**
   * 自动命名那个开关是配置项，写口就是全局那几格这一条（不另开一条 procedure）。
   *
   * 起手那份不写这一格（老配置里没有它是常事）：两个方向都写得进去、都读得回来，才说明这一个
   * 开关能关能开。
   */
  it("写 true / false 之后 config.get 读回来是新的，文件里也跟着落", async () => {
    const host = await newHost();
    // 起手那份没这一格：文件里就是不出现，缺省怎么算由自动命名那一侧判
    expect("autoTitle" in (await onDisk())).toBe(false);

    const on = await host.caller.config.update({ autoTitle: true });
    expect(on.config.autoTitle).toBe(true);
    expect((await host.caller.config.get()).config.autoTitle).toBe(true);
    expect((await onDisk()).autoTitle).toBe(true);

    const off = await host.caller.config.update({ autoTitle: false });
    expect(off.config.autoTitle).toBe(false);
    expect((await host.caller.config.get()).config.autoTitle).toBe(false);
    expect((await onDisk()).autoTitle).toBe(false);
  });

  /**
   * 非布尔值在边界上被拒：`"false"` 这种字符串一旦写进文件，自动命名那一侧只能把它当真值读，
   * 用户在界面上关了一个开关而请求照旧每段新会话发一次。
   */
  it("给了布尔之外的值：边界上拒掉，文件一个字都不动，内存那份也不动", async () => {
    const host = await newHost();
    const beforeText = await readFile(configPath, "utf-8");
    const beforeEvents = host.configEvents.length;

    await expect(
      host.caller.config.update({ autoTitle: "false" as unknown as boolean }),
    ).rejects.toThrow();

    expect(await readFile(configPath, "utf-8")).toBe(beforeText);
    expect(host.deps.config.read().autoTitle).toBeUndefined();
    expect(host.configEvents.length).toBe(beforeEvents);
    // 合法的值照样写得进去：拒的是这一格的取值，不是「不让改」
    const { config } = await host.caller.config.update({ autoTitle: false });
    expect(config.autoTitle).toBe(false);
  });
});

describe("配置面：中断策略两项", () => {
  it("改完当场赋到每一段活着的Agent上，不碰没有Agent的那一段，也不碰 maxToolOutput", async () => {
    const agents = new Map<string, FakeAgent>([
      ["s-1", {}],
      ["s-2", {}],
    ]);
    // 三段 session，两段活着（s-3 重启之后还没被叫醒）
    const host: Host = await newHost({ liveSessions: ["s-1", "s-2", "s-3"], agents });

    const { config } = await host.caller.config.update({
      abortedMessageStrategy: "drop",
      abortedToolRoundStrategy: "drop",
      maxToolOutput: 1_000,
    });

    expect(config.abortedMessageStrategy).toBe("drop");
    expect(config.abortedToolRoundStrategy).toBe("drop");

    // 两段活着的 Agent 都拿到了新值：不杀会话、不等下一次唤醒
    for (const sessionId of ["s-1", "s-2"]) {
      const agent = agents.get(sessionId);
      expect(agent?.abortedMessageStrategy).toBe("drop");
      expect(agent?.abortedToolRoundStrategy).toBe("drop");
      // `maxToolOutput` 不在 Agent 上（由 Scope 现读），这条路上一个字都不该写到那里
      expect("maxToolOutput" in (agent as object)).toBe(false);
    }

    // 没有 Agent 的那一段没有被凭空造出来
    expect(agents.has("s-3")).toBe(false);

    expect((await onDisk()).abortedMessageStrategy).toBe("drop");
    expect((await onDisk()).maxToolOutput).toBe(1_000);
  });
});

describe("配置面：默认项", () => {
  it("指到不存在的 id 被拒（invalid_params，不写盘），清空不校验", async () => {
    const host = await newHost();
    const beforeText = await readFile(configPath, "utf-8");

    const badModel = await hostErrorOf(
      host.caller.config.defaults.update({ defaultModel: "no-such-model" }),
    );
    expect(badModel.code).toBe("invalid_params");
    expect(badModel.details).toEqual({ entity: "model", modelId: "no-such-model" });

    const badAgent = await hostErrorOf(
      host.caller.config.defaults.update({ defaultAgent: "no-such-agent" }),
    );
    expect(badAgent.code).toBe("invalid_params");
    expect(badAgent.details).toEqual({
      entity: "agentDefinition",
      agentDefinitionId: "no-such-agent",
    });

    // 拒了就是没写：文件、内存那份都没变
    expect(await readFile(configPath, "utf-8")).toBe(beforeText);
    expect(host.deps.config.read().defaultModel).toBe("m-a1");

    // 清空不校验引用（清空之后没有指向，也就没有指错）
    const { config } = await host.caller.config.defaults.update({
      defaultModel: null,
      defaultImageModel: null,
    });
    expect(config.defaultModel).toBeUndefined();
    expect(config.defaultImageModel).toBeUndefined();
    expect((await onDisk()).defaultModel).toBeUndefined();
  });
});

/**
 * 改过的模型必须活过下一次启动。
 *
 * `ensureDefaultConfig()` 每次启动都跑一遍出厂同步（`syncManagedConfig`），而那条规则是
 * 「没标 `custom: true` 的一律整条换成出厂定义」。所以写入这一侧必须把用户改过的那一条转成
 * 自有 —— 否则表现就是「改完当场生效、重启之后全变回出厂值」，而且界面上一点线索都没有。
 */
describe("配置面：改过的模型要活过下一次启动", () => {
  it("出厂端点上的模型不可写：写它就是改一份会随发版覆盖掉的副本", async () => {
    // 用出厂那一套端点 + 其中一条模型：模型指的端点必须真在配置里（`assertWritable` 会查）
    const factoryModel = DEFAULT_APP_CONFIG.models[0]!;
    const host = await newHost({
      config: {
        ...CONFIG,
        endpoints: [...(DEFAULT_APP_CONFIG.endpoints ?? []), ...CONFIG.endpoints],
        models: [{ ...factoryModel }],
        defaultModel: factoryModel.id,
        defaultMigrationModel: factoryModel.id,
        namingModel: factoryModel.id,
      },
    });

    const error = await hostErrorOf(
      host.caller.config.models.update({
        id: factoryModel.id,
        change: { description: "我改过的描述" },
      }),
    );

    expect(error.code).toBe("invalid_params");
    // 文案说清为什么：这一条模型由代码提供，不是用户能改的副本
    expect(error.message).toContain("由代码提供");
  });

  it("新建的模型同样转为自有：出厂清单里没有它，同步不该把它丢掉", async () => {
    const host = await newHost();

    await host.caller.config.models.create({ model: model("mine", "ep-a") });

    const booted = await new ConfigManager(configPath).ensureDefaultConfig();
    expect(booted.models.some((item) => item.id === "mine")).toBe(true);
  });
});

describe("配置面：恢复出厂", () => {
  /** 出厂那一条模型 / 图模，拷一份当「用户把它改过、还标了自建」的样子 */
  function modifiedFactoryModel(): ModelDefinition {
    const factory = DEFAULT_APP_CONFIG.models.find((item) => item.id === "gpt-6-astra");
    if (factory === undefined) throw new Error("出厂清单里没有 gpt-6-astra");
    return {
      ...factory,
      name: "我改过的名字",
      // 出厂那条里没有这一格：恢复出厂要连它一起退场（整条换，不是叠补丁）
      version: 7,
    };
  }

  it("模型：出厂端点上的那条不给恢复出厂（它本来就是代码里的那份）", async () => {
    const factory = DEFAULT_APP_CONFIG.models.find((item) => item.id === "gpt-6-astra")!;
    const config: AppConfig = {
      ...CONFIG,
      endpoints: [...CONFIG.endpoints, endpoint("openai")],
      models: [...CONFIG.models, factory],
    };
    const host = await newHost({ config });

    const rejected = await hostErrorOf(host.caller.config.models.reset({ id: "gpt-6-astra" }));
    expect(rejected.code).toBe("invalid_params");
    expect(rejected.message).toContain("由代码提供");

    // 不是出厂的那几个：仍然按「没有这一条」报
    const notFactory = await hostErrorOf(host.caller.config.models.reset({ id: "m-a1" }));
    expect(notFactory.code).toBe("not_found");
  });

  /**
   * 出厂托管的那条不能删（删了下次启动会整份播回来），但一改就归用户、之后随便删。
   * `custom` 就是这一格的判据：写的时候置上，`reset` 交还。
   */
  it("图片模型：出厂托管的不许删，改过之后（custom）随便删", async () => {
    const factory = DEFAULT_APP_CONFIG.imageModels!.find((item) => item.id === "cogview-4")!;
    const config: AppConfig = {
      ...CONFIG,
      endpoints: [...CONFIG.endpoints, endpoint("bigmodelcn")],
      imageModels: [...CONFIG.imageModels!, { ...factory }],
    };
    const host = await newHost({ config });

    const refused = await hostErrorOf(host.caller.config.imageModels.delete({ id: "cogview-4" }));
    expect(refused.code).toBe("invalid_params");
    expect(refused.message).toContain("不能删");

    // 改一笔：这一条归用户了（`custom: true` 在同一笔里写进去）
    const edited = await host.caller.config.imageModels.update({
      id: "cogview-4",
      change: { name: "我的 CogView" },
    });
    expect(edited.config.imageModels!.find((item) => item.id === "cogview-4")!.custom).toBe(true);

    // 现在可以删
    const after = await host.caller.config.imageModels.delete({ id: "cogview-4" });
    expect(after.config.imageModels!.some((item) => item.id === "cogview-4")).toBe(false);
  });

  /**
   * 图片模型归用户，所以「恢复出厂」还有意义：它把这一条整条换回出厂播种时的那份。
   * 不是出厂清单里的那几条则照旧报 not_found（没有可恢复的东西）。
   */
  it("图片模型：出厂播种的那条可以恢复出厂，自建的不行", async () => {
    const host = await newHost();
    const factory = DEFAULT_APP_CONFIG.imageModels!.find((item) => item.id === "cogview-4")!;
    const edited: AppConfig = {
      ...CONFIG,
      // 出厂那条挂在 bigmodelcn 上：夹具里没有这个端点，补一条
      endpoints: [...CONFIG.endpoints, endpoint("bigmodelcn")],
      imageModels: [...CONFIG.imageModels!, { ...factory, name: "我改过的名字" }],
    };
    const editedHost = await newHost({ config: edited });

    const { config } = await editedHost.caller.config.imageModels.reset({ id: "cogview-4" });
    expect(config.imageModels!.find((item) => item.id === "cogview-4")!.name).toBe(factory.name);

    // 自建的那条没有「出厂」可恢复
    const mine = await hostErrorOf(host.caller.config.imageModels.reset({ id: "img-a1" }));
    expect(mine.code).toBe("not_found");
  });
});
