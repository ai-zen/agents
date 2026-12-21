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
  it("app.use 只登记：不装、不写字段；start() 才装，装完 installed() 才列出", async () => {
    const bed = await testbed("agents-plugin-", { start: false });
    opened.push({ bed });

    expect(bed.app.installed()).toEqual([]);
    expect(bed.app.serviceNames).toEqual([]);
    expect(bed.app.handoff).toBeUndefined();

    bed.app.use(probeBase);
    expect(bed.app.installed()).toEqual([]);
    expect((bed.app as ProbeFields).probeBase).toBeUndefined();

    await bed.app.start();
    expect(bed.app.installed()).toEqual([
      "builtin-tools",
      "user-tools",
      "skills",
      "mcp",
      "peer-sessions",
      "handoff",
      "probe-base",
    ]);
    expect((bed.app as ProbeFields).probeBase?.ping()).toBe("pong");
  }, 30_000);

  it("安装顺序：requires 指的先装，其余保持登记顺序", async () => {
    const bed = await testbed("agents-plugin-", { start: false });
    opened.push({ bed });
    const order: string[] = [];
    const tracked = (id: string, requires?: readonly string[]): Plugin => ({
      id,
      requires,
      install: () => {
        order.push(id);
      },
    });
    bed.app.use(tracked("late-needs-early", ["early"]));
    bed.app.use(tracked("first"));
    bed.app.use(tracked("early"));
    bed.app.use(tracked("second"));

    await bed.app.start();
    expect(order).toEqual(["early", "late-needs-early", "first", "second"]);
  }, 30_000);

  it("重名在 use 就抛；缺登记 / 成环在 start 才抛；start 之后 use 被拒", async () => {
    const missing = await testbed("agents-plugin-", { start: false });
    opened.push({ bed: missing });
    missing.app.use({ id: "orphan", requires: ["ghost"], install: () => undefined });
    expect(() => missing.app.use({ id: "orphan", install: () => undefined })).toThrow(
      "插件 id 重复：orphan",
    );
    await expect(missing.app.start()).rejects.toThrow(
      "无法安装插件「orphan」：它依赖的插件「ghost」没有登记（先用 app.use 登记它）",
    );
    expect(() => missing.app.use({ id: "late", install: () => undefined })).toThrow(
      "无法登记插件「late」：app.start() 之后不能再 app.use，插件必须在 start() 之前登记",
    );

    const ring = await testbed("agents-plugin-", { start: false });
    opened.push({ bed: ring });
    ring.app.use({ id: "ring-a", requires: ["ring-b"], install: () => undefined });
    ring.app.use({ id: "ring-b", requires: ["ring-a"], install: () => undefined });
    await expect(ring.app.start()).rejects.toThrow(
      "无法安装插件「ring-a」：插件依赖成环：ring-a → ring-b → ring-a",
    );
  }, 30_000);

  it("装到一半抛了：那一颗撤干净、前面装好的留着、start() 中断", async () => {
    const bed = await testbed("agents-plugin-", { start: false });
    opened.push({ bed });
    bed.app.use(probeBase);
    const bad: Plugin = {
      id: "bad",
      install(app: ProbeFields) {
        app.probe = { ping: () => "不该留下" };
        app.routes.push(probeRoutes);
        app.pipeline("innerLoopStart", async (_input, next) => await next());
        throw new Error("装到一半抛了");
      },
    };
    bed.app.use(bad);
    bed.app.use({
      id: "after-bad",
      install: () => {
        throw new Error("这一颗不该被装到");
      },
    });

    await expect(bed.app.start()).rejects.toThrow("装到一半抛了");
    expect((bed.app as ProbeFields).probeBase?.ping()).toBe("pong");
    expect((bed.app as ProbeFields).probe).toBeUndefined();
    expect(bed.app.routes.flatMap((table) => Object.keys(table))).not.toContain("probe.ping");
    expect(bed.app.pipelines.of("innerLoopStart")).toEqual([]);
    expect(bed.app.installed()).not.toContain("bad");
    expect(bed.app.installed()).not.toContain("after-bad");
  }, 30_000);

  it("服务字段 / routes / pipeline：握手报得出、线上调得到、钩子折得对", async () => {
    const bed = await testbed("agents-plugin-", { start: false });
    const one: { bed: McpTestbed; close?: () => Promise<void> } = { bed };
    opened.push(one);
    bed.app.use(probeBase);
    bed.app.use(probe);
    bed.app.use(new TrpcPlugin({ host: "127.0.0.1", port: 0 }));
    await bed.app.start();

    expect((bed.app as ProbeFields).probe?.ping()).toBe("pong");
    expect(seenHandoff).toBe(bed.app.handoff);
    expect(bed.app.serviceNames).toEqual(["handoff", "mcp", "trpc"]);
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
