/**
 * 插件那条口：一颗插件装进根，四个口各自留下看得见的痕迹（`TRD.md` §6.1 / §6.2 / §9）。
 *
 * 这一份钉的不是「登记过就算数」—— 每一件都从**外面**看：
 *
 * - `requires`：缺依赖与重名在装配期就抛（一句话说清是哪两颗）；
 * - `provide`：握手（`host.initialize`）的 `modules` 里报得出 `probe`；
 * - `routes.register`：握手的过程名里有 `probe.ping`，而且真过一条 ws 调得到它、拿得回它交的那个值；
 * - `pipeline`：`Pipelines.hooks()` 折出来的那一份内核钩子按 §6.2 的五条走（洋葱、短路、拒绝、抛错、
 *   安装期定死）。挂到执行体上那一句在 `session/Sessions.ts`（`session.agent.use(app.pipelines.hooks())`），
 *   它排在核心那几颗之后 —— 那一条要靠真跑一轮才看得见，这一份不造台面，见报告里的说明。
 *
 * 宿主是真的：`listen` 起一条 ws，客户端走 `connectHost` + `hostApiOf`，中间没有人替它答。
 */
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import type { App } from "./App.js";
import type { Plugin } from "./Plugin.js";
import { procedure, type ProcedureTable } from "../link/Procedures.js";
import { coreHandlers, coreProcedures } from "../link/coreProcedures.js";
import { connectHost, hostTransportOf } from "../server-client/hostClient.js";
import { hostApiOf } from "../server-client/hostApi.js";
import { listen, type Listening } from "../server/trpc.js";
import { testbed, type McpTestbed } from "../../test/bed.js";

/** 这一份起过的台面与监听：`afterEach` 逐个收掉（先连接后监听，最后删临时目录） */
const opened: { readonly bed: McpTestbed; listening?: Listening; close?: () => Promise<void> }[] =
  [];

afterEach(async () => {
  for (const one of opened.splice(0)) {
    await one.close?.();
    await one.listening?.close();
    await one.bed.dispose();
  }
});

/** `probe` 交回的那几条过程：一条查，入参出参都短 */
const probeProcedures = {
  "probe.ping": procedure({
    kind: "query",
    input: z.object({ text: z.string() }),
    output: z.object({ echoed: z.string(), stages: z.array(z.string()) }),
  }),
} satisfies ProcedureTable;

/**
 * 一颗最小的插件：四样口各用一次。`stages` 与插件实例放在模块顶层 —— 中间件记的那几笔要在断言那一侧
 * 读得到，而中间件的闭包只认这一份。
 */
const stages: string[] = [];

const probe: Plugin = {
  id: "probe",
  requires: ["probe-base"],
  install(app: App): void {
    app.provide("probe", () => ({ ping: () => "pong" }));
    // 表与实现一处登记：只登记表的话路由器会抛「有名字没有对应的实现」，这个口就白开
    app.routes.register(probeProcedures, {
      "probe.ping": ({ text }) => ({ echoed: text, stages: [...stages] }),
    });
    app.pipeline("innerLoopStart").use(async (_input, next) => {
      // 进入：记一笔，再往下走 —— 洋葱模型里这一笔在下一个中间件之前
      stages.push("enter");
      const result = await next();
      // 退出：记一笔，回到这一层
      stages.push("leave");
      return result;
    });
  },
};

/** `probe` 依赖的那一颗：只 `provide` 一个空模块，够证明「依赖装上了」 */
const probeBase: Plugin = {
  id: "probe-base",
  install(app: App): void {
    app.provide("probe-base", () => ({}));
  },
};

describe("插件那条口", () => {
  it("requires 缺依赖 / 重名：装配期就抛，句子点名是哪两颗", async () => {
    const bed = await testbed("agents-plugin-");
    opened.push({ bed });

    // 缺依赖：`probe` 要先装 `probe-base`
    expect(() => bed.app.install(probe)).toThrow(
      "插件「probe」要求先装「probe-base」：这一颗还没装上（要么漏装了，要么两颗互相依赖成环）",
    );
    // 装上依赖之后那一条再过
    bed.app.install(probeBase);
    expect(() => bed.app.install(probe)).not.toThrow();
    // 重名：同一个 id 装第二遍不许悄悄顶掉
    expect(() => bed.app.install(probe)).toThrow("插件重名：probe");
    // 根上先装的是那颗真插件（`plugins/builtin-tools`）：插件口上至少有一颗真来源，不是只有用例里的假货
    // 根上先装的是出厂那几颗（清单在宿主那一侧，`App` 一个插件都不装）：插件口上不止用例里的假货。
    // 头两格的次序是**产品次序**：`Sources` 去重是后注册者胜，内置最弱（`ACCEPTANCE.md` 5.15）
    const installed = bed.app.installed();
    expect(installed.slice(0, 2)).toEqual(["builtin-tools", "user-tools"]);
    expect(installed.slice(-2)).toEqual(["probe-base", "probe"]);
  }, 30_000);

  it("provide / routes / pipeline：握手报得出、线上调得到、钩子折得对", async () => {
    const bed = await testbed("agents-plugin-");
    const one: { bed: McpTestbed; listening?: Listening; close?: () => Promise<void> } = { bed };
    opened.push(one);
    bed.app.install(probeBase);
    bed.app.install(probe);

    // 根上挂着的模块名：`modules` 那一格报的就是它（插件 id 不进握手）
    expect(bed.app.modules.names()).toEqual(["mcp", "handoff", "probe-base", "probe"]);

    // 起一条真 ws：过程表是核心表 + 插件登记的那一张，实现表多一格 `probe.ping`
    const listening = await listen({
      app: bed.app,
      host: "127.0.0.1",
      port: 0,
      procedures: coreProcedures,
      // 只给核心那一份实现：插件那一份由 `listen` 从 `app.routes.handlers()` 并进来
      //（这一条就是「`routes.register` 真的带得上实现」的判据）
      handlers: coreHandlers(bed.app),
      discoveryFile: `${bed.paths.databaseFile}.host.json`,
      version: "0.0.0-test",
      dataRoot: bed.root,
    });
    one.listening = listening;

    // 连上去要交令牌：这一条本来就拿着根（`bed.app`），凭证域造一串就用它 —— 闸问的就是这一串
    const { token } = bed.app.credentials.create("test");
    const connection = await connectHost(listening.url, { token });
    one.close = () => connection.close();
    const transport = hostTransportOf(connection);

    // ① 握手：modules 里有 probe，procedures 里有 probe.ping（两格都是路由器与登记表派生的）
    const hello = (await transport.query("host.initialize", undefined)) as {
      modules: string[];
      procedures: string[];
    };
    expect(hello.modules).toEqual(["mcp", "handoff", "probe-base", "probe"]);
    expect(hello.procedures).toContain("probe.ping");
    expect(hello.procedures).toContain("session.history");

    // ② 过程真的过线：客户端这一侧按同一张表（核心 + 插件那几张）派生调用口
    const api = hostApiOf(transport, bed.app.routes.list()) as unknown as Record<
      string,
      { query: (input: unknown) => Promise<unknown> }
    >;
    await expect(api["probe.ping"].query({ text: "hi" })).resolves.toEqual({
      echoed: "hi",
      stages: [],
    });

    // ③ 中间件链：洋葱模型（进入、退出各一笔）
    stages.length = 0;
    const hooks = bed.app.pipelines.hooks();
    expect(await hooks.onInnerLoopStart?.({} as never)).toBeUndefined();
    expect(stages).toEqual(["enter", "leave"]);
  }, 30_000);

  it("hooks()：短路 / 拒绝 / 抛错 / 安装期定死，四条各自钉一格", async () => {
    const bed = await testbed("agents-plugin-");
    opened.push({ bed });
    const app = bed.app;

    // 同一档两道中间件：第二道不调 next() 就返回 —— 洋葱在第一道看来只有「进入」，第二道之后没有了
    const order: string[] = [];
    app.pipeline("toolEnd").use(async (_input, next) => {
      order.push("outer-enter");
      const result = await next();
      order.push("outer-leave");
      return result;
    });
    app.pipeline("toolEnd").use(async () => {
      order.push("inner");
      // 不调 next()：短路，且它交回的那一句就是这一阶段的返回值（内核把它当拒绝形状）
      return "这一下不跑了";
    });
    // 抛错：不在这里捕，交给该阶段的调用方（内核自己那一层报 `failed`）
    app.pipeline("init").use(async () => {
      throw new Error("中间件炸了");
    });

    // 折出来的是安装期那一份：此后 `use` 再往上加，不影响已经交出去的那一份
    const hooks = app.pipelines.hooks();
    app.pipeline("toolEnd").use(async () => {
      order.push("late");
      return undefined;
    });

    expect(await hooks.onToolEnd?.({} as never)).toBe("这一下不跑了");
    expect(order).toEqual(["outer-enter", "inner", "outer-leave"]);
    await expect(async () => await hooks.onInit?.()).rejects.toThrow("中间件炸了");
    // 折过之后没登记过的那一档不出现（不是挂一个空函数）
    expect(hooks.onInnerLoopEnd).toBeUndefined();
  }, 30_000);
});
