import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import type { App } from "./App.js";
import type { Plugin } from "./Plugin.js";
import { procedure, type ProcedureTable } from "../link/Procedures.js";
import { builtinHandlers, builtinProcedures } from "../link/tables.js";
import { connectHost, hostTransportOf } from "../server-client/hostClient.js";
import { hostApiOf } from "../server-client/hostApi.js";
import { listen, type Listening } from "../server/trpc.js";
import { testbed, type McpTestbed } from "../../test/bed.js";

const opened: { readonly bed: McpTestbed; listening?: Listening; close?: () => Promise<void> }[] =
  [];

afterEach(async () => {
  for (const one of opened.splice(0)) {
    await one.close?.();
    await one.listening?.close();
    await one.bed.dispose();
  }
});

const probeProcedures = {
  "probe.ping": procedure({
    kind: "query",
    input: z.object({ text: z.string() }),
    output: z.object({ echoed: z.string(), stages: z.array(z.string()) }),
  }),
} satisfies ProcedureTable;

const stages: string[] = [];

const probe: Plugin = {
  id: "probe",
  requires: ["probe-base"],
  install(app: App): void {
    app.provide("probe", () => ({ ping: () => "pong" }));

    app.routes.register(probeProcedures, {
      "probe.ping": ({ text }) => ({ echoed: text, stages: [...stages] }),
    });
    app.pipeline("innerLoopStart").use(async (_input, next) => {

      stages.push("enter");
      const result = await next();

      stages.push("leave");
      return result;
    });
  },
};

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

    expect(() => bed.app.install(probe)).toThrow(
      "插件「probe」要求先装「probe-base」：这一颗还没装上（要么漏装了，要么两颗互相依赖成环）",
    );

    bed.app.install(probeBase);
    expect(() => bed.app.install(probe)).not.toThrow();

    expect(() => bed.app.install(probe)).toThrow("插件重名：probe");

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

    expect(bed.app.modules.names()).toEqual(["mcp", "handoff", "probe-base", "probe"]);

    const listening = await listen({
      app: bed.app,
      host: "127.0.0.1",
      port: 0,
      procedures: builtinProcedures,

      handlers: builtinHandlers(bed.app),
      discoveryFile: `${bed.paths.databaseFile}.host.json`,
      version: "0.0.0-test",
      dataRoot: bed.root,
    });
    one.listening = listening;

    const { token } = bed.app.credentials.create("test");
    const connection = await connectHost(listening.url, { token });
    one.close = () => connection.close();
    const transport = hostTransportOf(connection);

    const hello = (await transport.query("host.initialize", undefined)) as {
      modules: string[];
      procedures: string[];
    };
    expect(hello.modules).toEqual(["mcp", "handoff", "probe-base", "probe"]);
    expect(hello.procedures).toContain("probe.ping");
    expect(hello.procedures).toContain("session.history");

    const api = hostApiOf(transport, bed.app.routes.list()) as unknown as Record<
      string,
      { query: (input: unknown) => Promise<unknown> }
    >;
    await expect(api["probe.ping"].query({ text: "hi" })).resolves.toEqual({
      echoed: "hi",
      stages: [],
    });

    stages.length = 0;
    const hooks = bed.app.pipelines.hooks();
    expect(await hooks.onInnerLoopStart?.({} as never)).toBeUndefined();
    expect(stages).toEqual(["enter", "leave"]);
  }, 30_000);

  it("hooks()：短路 / 拒绝 / 抛错 / 安装期定死，四条各自钉一格", async () => {
    const bed = await testbed("agents-plugin-");
    opened.push({ bed });
    const app = bed.app;

    const order: string[] = [];
    app.pipeline("toolEnd").use(async (_input, next) => {
      order.push("outer-enter");
      const result = await next();
      order.push("outer-leave");
      return result;
    });
    app.pipeline("toolEnd").use(async () => {
      order.push("inner");

      return "这一下不跑了";
    });

    app.pipeline("init").use(async () => {
      throw new Error("中间件炸了");
    });

    const hooks = app.pipelines.hooks();
    app.pipeline("toolEnd").use(async () => {
      order.push("late");
      return undefined;
    });

    expect(await hooks.onToolEnd?.({} as never)).toBe("这一下不跑了");
    expect(order).toEqual(["outer-enter", "inner", "outer-leave"]);
    await expect(async () => await hooks.onInit?.()).rejects.toThrow("中间件炸了");

    expect(hooks.onInnerLoopEnd).toBeUndefined();
  }, 30_000);
});
