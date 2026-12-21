import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import type { App } from "./App.js";
import type { Plugin } from "./Plugin.js";
import { hostProcedure, type HostRoutes } from "../plugins/trpc/t.js";
import { connectHost, hostTransportOf } from "../server-client/hostClient.js";
import { hostApiOf } from "../server-client/hostApi.js";
import { TrpcPlugin } from "../plugins/trpc/index.js";
import type { Handoff } from "../plugins/handoff/Handoff.js";
import { testbed, type McpTestbed } from "../../test/bed.js";

const opened: { readonly bed: McpTestbed; close?: () => Promise<void> }[] = [];

afterEach(async () => {
  for (const one of opened.splice(0)) {
    await one.close?.();
    await one.bed.app.stop();
    await one.bed.dispose();
  }
});
const probeRoutes = {
  "probe.ping": hostProcedure
    .input(z.object({ text: z.string() }))
    .output(z.object({ echoed: z.string(), stages: z.array(z.string()) }))
    .query(({ input }) => ({ echoed: input.text, stages: [...stages] })),
} as const satisfies HostRoutes;

const stages: string[] = [];

interface ProbeService {
  ping(): string;
}

type ProbeFields = App & {
  probe?: ProbeService;
  probeBase?: ProbeService;
};

let seenHandoff: Handoff | undefined;

const probe: Plugin = {
  id: "probe",
  requires: ["probe-base"],
  install(app: ProbeFields & { probeBase: ProbeService; handoff: Handoff }): void {
    app.probe = app.probeBase;
    seenHandoff = app.handoff;

    app.routes.push(probeRoutes);
    app.pipeline("innerLoopStart", async (_input, next) => {
      stages.push("enter");
      const result = await next();

      stages.push("leave");
      return result;
    });
  },
};

const probeBase: Plugin = {
  id: "probe-base",
  install(app: ProbeFields): void {
    app.probeBase = { ping: () => "pong" };
  },
};

describe("插件那条口", () => {
  it("requires 缺依赖 / 重名：装配期就抛，句子点名是哪两颗", async () => {
    const bed = await testbed("agents-plugin-");
    opened.push({ bed });

    expect(() => bed.app.use(probe)).toThrow(
      "无法安装插件「probe」：它依赖的插件「probe-base」尚未安装（可能被遗漏，或两个插件相互依赖形成循环）",
    );

    bed.app.use(probeBase);
    expect(() => bed.app.use(probe)).not.toThrow();

    expect(() => bed.app.use(probe)).toThrow("插件 id 重复：probe");

    const installed = bed.app.installed();
    expect(installed.slice(0, 2)).toEqual(["builtin-tools", "user-tools"]);
    expect(installed.slice(-2)).toEqual(["probe-base", "probe"]);
  }, 30_000);

  it("服务字段 / routes / pipeline：握手报得出、线上调得到、钩子折得对", async () => {
    const bed = await testbed("agents-plugin-");
    const one: { bed: McpTestbed; close?: () => Promise<void> } = { bed };
    opened.push(one);
    bed.app.use(probeBase);
    bed.app.use(probe);

    expect((bed.app as ProbeFields).probe?.ping()).toBe("pong");
    expect(seenHandoff).toBe(bed.app.handoff);
    expect(bed.app.serviceNames).toEqual(["handoff", "mcp"]);

    bed.app.use(new TrpcPlugin({ host: "127.0.0.1", port: 0 }));
    await bed.app.start();
    const url = bed.app.trpc?.url;
    if (url === undefined) throw new Error("这根上没有 app.trpc：用例装的那一颗不见了");

    const { token } = bed.app.credentials.create("test");
    const connection = await connectHost(url, { token });
    one.close = () => connection.close();
    const transport = hostTransportOf(connection);

    const hello = (await transport.query("host.initialize", undefined)) as {
      modules: string[];
      procedures: string[];
    };
    expect(hello.modules).toEqual(["handoff", "mcp", "trpc"]);
    expect(hello.procedures).toContain("probe.ping");
    expect(hello.procedures).toContain("session.history");

    const api = hostApiOf(transport, bed.app.routes) as unknown as Record<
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
    app.pipeline("toolEnd", async (_input, next) => {
      order.push("outer-enter");
      const result = await next();
      order.push("outer-leave");
      return result;
    });
    app.pipeline("toolEnd", async () => {
      order.push("inner");

      return "这一下不跑了";
    });

    app.pipeline("init", async () => {
      throw new Error("中间件炸了");
    });

    const hooks = app.pipelines.hooks();
    app.pipeline("toolEnd", async () => {
      order.push("late");
      return undefined;
    });

    expect(await hooks.onToolEnd?.({} as never)).toBe("这一下不跑了");
    expect(order).toEqual(["outer-enter", "inner", "outer-leave"]);
    await expect(async () => await hooks.onInit?.()).rejects.toThrow("中间件炸了");

    expect(hooks.onInnerLoopEnd).toBeUndefined();
  }, 30_000);
});
