/**
 * crash 的那一条用例：**同一段会话失败两次，同码的通知只留一条，且它指的是新的那一份现场**。
 *
 * 为什么是这一条（`TRD.md` §13 的判据「人会做错、且错了没人发现」）：
 *
 * 1. 端点坏了会让同一句话连撞十几次，每撞一次各落一份现场。逐次推通知的话，通知栏被同一个意思刷满，
 *    而先推出去的那几条指的是已经被后一份顶替掉的路径 —— 用户按着那一条去找文件，找到的是旧现场，
 *    而两件事都不会报错。所以「先摘上一条、再推这一条」那一步是这一块的全部内容；把这一步去掉，
 *    下面的第一条判据（只有一条通知）当场红。
 * 2. 只留一条还不够：留下来的那一条必须指着**新的**那一份。摘了旧的、推的却是旧的，或者干脆不推
 *    新的而留着旧的，界面上同样只有一条，而它指向的东西已经过期 —— 所以判据二逐字比路径。
 *
 * 台面是真的 `App`（真的 `Sessions`、真的 `Session`、真的通知域、真的落盘目录），只有模型是一台
 * 一定失败的替身：它不连网，投一次话就报一次 `AgentError("request-failed")`，于是「失败几次」由
 * 用例决定，不由网络决定。数据根在临时目录里，`afterEach` 里收会话、删目录。
 */
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { AgentError, Model } from "@ai-zen/agents-core";
import type { AgentNS, ModelDeclaration } from "@ai-zen/agents-core";
import { afterEach, describe, expect, it } from "vitest";

import { App } from "../../app/App.js";
import { pathsFor } from "../../host/paths.js";
import type { EndpointModelOptions } from "../../models/EndpointModel.js";
import { MODEL_FAMILIES } from "../../models/registry.js";
import { MemoryBlobs } from "../../store/MemoryBlobs.js";
import { MemoryStore } from "../../store/MemoryStore.js";
import { pathsUnder, tempDir, testSeed, until, seedCatalog } from "../../../test/bed.js";
import { CRASH_DUMP_NOTICE_CODE, crash } from "./index.js";

/** 起过的那几台：`afterEach` 逐个收干净（先收会话再删目录，收尾那一步还要往数据根上写） */
const opened: { readonly root: string; readonly app: App }[] = [];

afterEach(async () => {
  for (const one of opened.splice(0)) {
    await one.app.sessions.closeAll();
    await rm(one.root, { recursive: true, force: true });
  }
});

/** 那个连不上的地址：替身不真的发请求，它只是把同一句话放进错误里 */
const BROKEN_URL = "http://127.0.0.1:1/v1";


/**
 * 一台一定失败的模型：`run` 一被调到就抛 `AgentError("request-failed")`，与真端点连不上时内核收到
 * 的那一类错误同一个码、同一句话的形状。
 *
 * 为什么用替身而不是真去连一个关掉的端口：这一条用例数的是「失败了几次」，次数必须由用例决定；
 * 真端口还牵扯重试语义与连接超时，那两样都不是这一块的事。
 */
class BrokenModel extends Model<{ signal?: AbortSignal; onopen?: () => void }> {
  readonly id = "broken";
  readonly declaration: ModelDeclaration = { input: ["text"], tools: false };

  /**
   * 造它的那一格（`id` / `baseUrl` / 钥匙 / 声明）一格都不用：这台不连网，失败由它自己给。
   * 收下这一格是因为 `resolveModel` 按族造模型时就是这么造的（`EndpointModelOptions`）。
   */
  constructor(readonly options: EndpointModelOptions) {
    super();
  }

  async *run(): AsyncIterable<AgentNS.Delta> {
    throw new AgentError("request-failed", `连不上「${BROKEN_URL}/chat/completions」：fetch failed`);
  }

  // `run` 整段覆盖了，下面几格永远不会被调到 —— 交回一句说清的话，而不是空实现
  protected formatBody(): unknown {
    throw new Error("BrokenModel 覆盖了 run，formatBody 不该被调到");
  }
  protected async post(): Promise<AsyncIterable<unknown>> {
    throw new Error("BrokenModel 覆盖了 run，post 不该被调到");
  }
  protected async *formatStream(): AsyncIterable<AgentNS.Delta> {
    throw new Error("BrokenModel 覆盖了 run，formatStream 不该被调到");
  }
  protected formatError(error: unknown): never {
    throw error;
  }
}

/**
 * 用例登记的那一族（`models[].family` 指到这里）：`resolveModel` 按名字查表造模型，这是用例唯一
 * 一条「让这一段用某台指定的模型」的合法缝 —— 根上没有第二个口子（`AppDeps.model` 已经删了）。
 * 表是进程里那一张，用例文件之间各自隔离（vitest 按文件起 worker）。
 */
const BROKEN_FAMILY = "test-broken";

/** 一条模型的族名是唯一要写下的形状知识：表里没有这个名字，解析那一刻就报「这一版没有它的实现」 */
MODEL_FAMILIES[BROKEN_FAMILY] = BrokenModel;

/** 一份配置：一条端点 + 一条模型 + 全局默认，三级里第三级指着上面那台替身 */
const BROKEN_CONFIG = {
  version: 2,
  endpoints: [{ id: "broken", baseUrl: BROKEN_URL, apiKey: "crash-test" }],
  models: [{ id: "broken", endpointId: "broken", modelName: "broken", family: BROKEN_FAMILY }],
};

/**
 * 一份台面：临时数据根（含一条定义）+ 真装配起来的根，只装 `crash` 这一颗。
 *
 * 定义写进盘是为了建行时不落到占位 id 上（那会往 stderr 记一句与这一块无关的话）；
 * 这一段要不要权限无所谓 —— 这一条用例走的是「模型一定失败」，装配出来的是空权限也照样失败。
 */
async function testbed(): Promise<{
  readonly root: string;
  readonly app: App;
  readonly cwd: string;
  readonly dataRoot: string;
}> {
  const root = await tempDir("agents-crash-");
  const cwd = join(root, "project");
  await mkdir(cwd, { recursive: true });
  const paths = pathsUnder(root);
  await mkdir(paths.agentsDir, { recursive: true });
  await writeFile(
    join(paths.agentsDir, "default.json"),
    JSON.stringify({
      version: 2,
      id: "default",
      name: "Crash testbed",
      messages: [{ role: "system", content: "You are the crash testbed assistant." }],
      permissions: { tools: { allow: ["*"] }, skills: { allow: [] }, mcps: { allow: [] }, subagents: { allow: [] } },
    }),
    "utf-8",
  );

  const app = new App({
    store: new MemoryStore(),
    blobs: new MemoryBlobs(),
    // 一条配置里真有这条模型（端点、模型、默认三级都指它）：模型由 `resolveModel` 按 `family` 造，
    // 造出来的就是上面那台一定失败的替身。根上没有任何「没有配置就换一台」的口子
    config: { read: async () => BROKEN_CONFIG, write: async () => {} },
    // 偏好那几格住在 `settings.json`（`TRD.md` §18.3）：全局默认模型是设置
    settings: { read: async () => JSON.stringify({ defaultModel: "broken" }), write: async () => {} },
    paths,
    // 出厂清单由用例自己交一份最小的（`testSeed`）：用例不依赖产品那份默认实现
    seed: testSeed(),
  });
  seedCatalog(app, BROKEN_CONFIG);
  app.install(crash);
  // 配置与定义要读进来：模型走三级解析（第一、二级都在这一份里），那三处读的是内存里这一份。
  // 不调 `App.start()`：那一趟会顺着出厂清单把上面刚写好的定义重写一遍（`ensureDefaultAgent`）
  await app.settings.load();
  await app.config.reload();
  await app.definitions.load();
  opened.push({ root, app });
  return { root, app, cwd, dataRoot: paths.dataRoot };
}

/** 那一份目录里现在有哪几份现场（目录还没建出来时是空表） */
async function dumpFiles(dir: string): Promise<string[]> {
  return (await readdir(dir).catch(() => [] as string[])).sort();
}

/**
 * 等到这一格成立。`test/mcp.ts` 的 `until` 只收同步判据，而这里要读盘 —— 读一次目录是异步的，
 * 拿一个缓存变量绕过去的话，判据会对着上一拍的样子说话。
 */
async function untilAsync(
  check: () => Promise<boolean>,
  what: string,
  timeoutMs = 10_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await check()) return;
    if (Date.now() > deadline) throw new Error(`等了 ${timeoutMs}ms 还没有：${what}`);
    await new Promise((done) => setTimeout(done, 20));
  }
}

describe("崩溃现场", () => {
  it("同一段会话失败两次：同码通知只留一条，且它指的是新的那一份现场", async () => {
    const { app, cwd, dataRoot } = await testbed();
    // 现场落在这一代目录下（`<数据根>/v2/logs/crash`）：位置只从 `pathsFor` 拼，用例不自己接一层
    const crashDir = join(pathsFor(dataRoot).logs, "crash");
    const workspace = app.workspaces.ensure(cwd);
    const row = app.sessions.create({ workspaceId: workspace.id, agentId: "default" });
    // 名字自己起：自动起名会在这一批跑完之后另发一次请求，把「第几次失败」的时序搅乱
    app.sessions.patch(row.id, { name: "崩溃现场那一段", nameSource: "user" });
    const live = await app.sessions.wake(row.id);

    // 第一次失败：现场落一份
    const firstEnded = new Promise<void>((done) => live.onTurnEnded(() => done()));
    live.push({ content: "第一句：这一轮必然失败" });
    await firstEnded;
    await untilAsync(async () => (await dumpFiles(crashDir)).length === 1, "第一份现场落盘");
    const [firstDump] = await dumpFiles(crashDir);
    // 现场里写的是那一刻的整段消息，失败的那一条在上面（「能复盘」的全部依据就是这两样）
    const captured = JSON.parse(await readFile(join(crashDir, firstDump!), "utf8")) as {
      sessionId: string;
      error?: { message?: string };
      messages: { role: string; status?: string }[];
    };
    expect(captured.sessionId).toBe(row.id);
    expect(captured.messages.some((message) => message.role === "assistant" && message.status === "error")).toBe(true);
    expect(captured.error?.message).toContain("连不上");
    // 一份现场对应一条通知：会话级、同码
    await until(
      () => app.notices.list(row.id).filter((notice) => notice.code === CRASH_DUMP_NOTICE_CODE).length === 1,
      "第一次失败之后推出一条 crash_dump 通知",
    );

    // 第二次失败：同一段会话再撞一次同一个坏端点
    const secondEnded = new Promise<void>((done) => live.onTurnEnded(() => done()));
    live.push({ content: "第二句：这一轮也失败" });
    await secondEnded;
    await untilAsync(async () => (await dumpFiles(crashDir)).length >= 2, "第二份现场落盘");
    const dumps = await dumpFiles(crashDir);
    const newest = dumps.at(-1)!;
    expect(newest).not.toBe(firstDump);
    await until(
      () => app.notices.list(row.id).some((notice) => notice.message.includes(join(crashDir, newest))),
      "那条通知指着新的那一份现场",
    );

    const notices = app.notices.list(row.id).filter((notice) => notice.code === CRASH_DUMP_NOTICE_CODE);
    // 判据一：一条。推第二条时不摘上一条，这里是 2 —— 这一条用例在这里红
    expect(notices).toHaveLength(1);
    // 判据二：留着的那一条指新的那一份，不是被顶替掉的旧那一份
    expect(notices[0]!.message).toContain(join(crashDir, newest));
    expect(notices[0]!.message).not.toContain(join(crashDir, firstDump!));
    // 判据三：永久 —— 路径是事后才用得到的，几秒就消失的一条等于没给
    expect(notices[0]!.durationMs).toBeNull();
  }, 30_000);
});
