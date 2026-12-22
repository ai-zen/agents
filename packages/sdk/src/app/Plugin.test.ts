import { afterEach, describe, expect, it } from "vitest";
import { stat } from "node:fs/promises";

import { z } from "zod";

import type { App } from "./App.js";
import type { Plugin } from "./Plugin.js";
import { RegistrationScope } from "./scope.js";
import { hostProcedure, type HostRoutes } from "../plugins/trpc/t.js";
import { getUntypedClient } from "@trpc/client";
import { connectHost } from "../server-client/hostClient.js";
import { TrpcPlugin } from "../plugins/trpc/index.js";
import { ConfigPlugin } from "../plugins/config/index.js";
import { DefinitionsPlugin } from "../plugins/definitions/index.js";
import { SettingsPlugin } from "../plugins/settings/index.js";
import type { Handoff } from "../plugins/handoff/Handoff.js";
import { testbed, type McpTestbed } from "../../test/bed.js";
import { en } from "./translator/en.js";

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
    expect(bed.app.hasService("handoff")).toBe(false);
    expect(bed.app.store).toBeUndefined();
    expect(bed.app.blobs).toBeUndefined();
    expect(bed.app.settings).toBeUndefined();
    expect(bed.app.config).toBeUndefined();
    expect(bed.app.definitions).toBeUndefined();

    bed.app.use(probeBase);
    expect(bed.app.installed()).toEqual([]);
    expect((bed.app as ProbeFields).probeBase).toBeUndefined();

    await bed.app.start();
    expect(bed.app.installed()).toEqual([
      "settings",
      "definitions",
      "search",
      "credentials",
      "asset",
      "form",
      "models",
      "notice",
      "session",
      "workspace",
      "memory-store",
      "config",
      "memory-blobs",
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
      "duplicate plugin id: orphan",
    );
    await expect(missing.app.start()).rejects.toThrow(
      "cannot install plugin orphan: required plugin ghost is not registered (call app.use first)",
    );
    expect(() => missing.app.use({ id: "late", install: () => undefined })).toThrow(
      "app.use(late): plugins must be registered before start()",
    );

    const ring = await testbed("agents-plugin-", { start: false });
    opened.push({ bed: ring });
    ring.app.use({ id: "ring-a", requires: ["ring-b"], install: () => undefined });
    ring.app.use({ id: "ring-b", requires: ["ring-a"], install: () => undefined });
    await expect(ring.app.start()).rejects.toThrow(
      "cannot install plugin ring-a: dependency cycle: ring-a -> ring-b -> ring-a",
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

  it("RegistrationScope.rollback 按登记逆序跑 undo", () => {
    const scope = new RegistrationScope();
    const order: number[] = [];
    scope.record(() => order.push(1));
    scope.record(() => order.push(2));
    scope.record(() => order.push(3));
    scope.rollback();
    expect(order).toEqual([3, 2, 1]);
  });

  it("install 允许嵌套：内层只弹自己那层，外层在后面登记的照样按外层撤", async () => {
    const bed = await testbed("agents-plugin-", { start: false });
    opened.push({ bed });
    const inner: Plugin = {
      id: "inner",
      install(app: ProbeFields) {
        app.probe = { ping: () => "inner" };
      },
    };
    const outer: Plugin = {
      id: "outer",
      async install(app: ProbeFields) {
        await app.install(inner);
        app.probeBase = { ping: () => "outer" };
        app.pipeline("innerLoopStart", async (_input, next) => await next());
        app.settings.register({ key: "outerKey", type: "boolean", default: false, label: "outer" });
      },
    };
    bed.app.use(outer);
    await bed.app.start();

    expect(bed.app.installed()).toEqual(expect.arrayContaining(["inner", "outer"]));
    expect((bed.app as ProbeFields).probe?.ping()).toBe("inner");
    expect((bed.app as ProbeFields).probeBase?.ping()).toBe("outer");
    expect(bed.app.pipelines.of("innerLoopStart")).toHaveLength(1);
    expect(bed.app.settings.rows().some((row) => row.key === "outerKey")).toBe(true);

    await bed.app.unuse("inner");
    expect((bed.app as ProbeFields).probe).toBeUndefined();
    expect(bed.app.pipelines.of("innerLoopStart")).toHaveLength(1);
    expect(bed.app.settings.rows().some((row) => row.key === "outerKey")).toBe(true);

    await bed.app.unuse("outer");
    expect(bed.app.pipelines.of("innerLoopStart")).toEqual([]);
    expect(bed.app.settings.rows().some((row) => row.key === "outerKey")).toBe(false);
    expect(bed.app.installed()).not.toContain("outer");
  }, 30_000);

  it("外层 install 抛错：它嵌套装上的内层跟着卸掉、字段不留", async () => {
    const bed = await testbed("agents-plugin-", { start: false });
    opened.push({ bed });
    const inner: Plugin = {
      id: "inner",
      install(app: ProbeFields) {
        app.probe = { ping: () => "inner" };
      },
    };
    const outer: Plugin = {
      id: "outer",
      async install(app: ProbeFields) {
        await app.install(inner);
        throw new Error("outer 装到一半抛了");
      },
    };
    bed.app.use(outer);
    await expect(bed.app.start()).rejects.toThrow("outer 装到一半抛了");

    expect(bed.app.installed()).not.toContain("inner");
    expect(bed.app.installed()).not.toContain("outer");
    expect((bed.app as ProbeFields).probe).toBeUndefined();
  }, 30_000);

  it("unuse：没装过就报；被依赖的拒；uninstall 先于 undo，登记物一起撤", async () => {
    const bed = await testbed("agents-plugin-", { start: false });
    opened.push({ bed });
    const trail: string[] = [];
    const base: Plugin = {
      id: "base",
      install(app: ProbeFields) {
        app.probeBase = { ping: () => "base" };
        app.routes.push(probeRoutes);
        app.settings.register({ key: "baseKey", type: "boolean", default: false, label: "base" });
        app.pipeline("innerLoopStart", async (_input, next) => await next());
        app.sources.register({
          id: "base-source",
          discover: async () => undefined,
          candidates: () => [],
          instantiate: () => [],
        });
        app.rows.claim("session", { key: "baseCell", fold: () => ({}) });
      },
      uninstall(app: ProbeFields) {
        trail.push(`uninstall:${app.probeBase?.ping()}`);
      },
    };
    const dependent: Plugin = {
      id: "dependent",
      requires: ["base"],
      install: () => undefined,
    };
    bed.app.use(base);
    bed.app.use(dependent);
    await bed.app.start();

    await expect(bed.app.unuse("ghost")).rejects.toThrow(
      "app.unuse(ghost): no such installed plugin",
    );
    await expect(bed.app.unuse("base")).rejects.toMatchObject({
      category: "invalid-params",
      code: "plugin-in-use",
      message: 'Cannot uninstall plugin "base": "dependent" depends on it',
    });
    expect((bed.app as ProbeFields).probeBase?.ping()).toBe("base");

    await bed.app.unuse("dependent");
    expect(bed.app.installed()).not.toContain("dependent");
    expect(bed.app.installed()).toContain("base");

    await bed.app.unuse("base");
    expect(trail).toEqual(["uninstall:base"]);
    expect((bed.app as ProbeFields).probeBase).toBeUndefined();
    expect(bed.app.routes.flatMap((table) => Object.keys(table))).not.toContain("probe.ping");
    expect(bed.app.settings.rows().some((row) => row.key === "baseKey")).toBe(false);
    expect(bed.app.pipelines.of("innerLoopStart")).toEqual([]);
    expect(bed.app.sources.list().some((one) => one.id === "base-source")).toBe(false);
    expect(bed.app.rows.claims("session").map((one) => one.key)).not.toContain("baseCell");
    expect(bed.app.installed()).not.toContain("base");
  }, 30_000);

  it("uninstall 抛错：中止卸载并抛出来，插件与登记物原样留着", async () => {
    const bed = await testbed("agents-plugin-", { start: false });
    opened.push({ bed });
    const stubborn: Plugin = {
      id: "stubborn",
      install(app: ProbeFields) {
        app.probe = { ping: () => "still here" };
        app.routes.push(probeRoutes);
      },
      uninstall() {
        throw new Error("还不想走");
      },
    };
    bed.app.use(stubborn);
    await bed.app.start();

    await expect(bed.app.unuse("stubborn")).rejects.toMatchObject({
      category: "internal",
      code: "plugin-uninstall-failed",
      message: 'The uninstall of plugin "stubborn" threw: 还不想走',
    });
    expect((bed.app as ProbeFields).probe?.ping()).toBe("still here");
    expect(bed.app.routes.flatMap((table) => Object.keys(table))).toContain("probe.ping");
    expect(bed.app.installed()).toContain("stubborn");
  }, 30_000);

  it("use 了还没 start：unuse 只从登记表删，start() 不会装它", async () => {
    const bed = await testbed("agents-plugin-", { start: false });
    opened.push({ bed });
    bed.app.use(probeBase);
    await bed.app.unuse("probe-base");
    await bed.app.start();
    expect((bed.app as ProbeFields).probeBase).toBeUndefined();
    expect(bed.app.installed()).not.toContain("probe-base");
  }, 30_000);

  it("unuseAll：依赖方先卸、被依赖的后卸（即使登记顺序相反）", async () => {
    const bed = await testbed("agents-plugin-", { start: false });
    opened.push({ bed });
    const order: string[] = [];
    const hook = (id: string): Plugin => ({
      id,
      install: () => undefined,
      uninstall: () => {
        order.push(id);
      },
    });
    const base = hook("base");
    const dependent: Plugin = { ...hook("dependent"), requires: ["base"] };
    bed.app.use(dependent);
    bed.app.use(base);
    await bed.app.start();

    await bed.app.unuseAll(["base", "dependent"]);
    expect(order).toEqual(["dependent", "base"]);
    expect(bed.app.installed()).not.toContain("dependent");
    expect(bed.app.installed()).not.toContain("base");
  }, 30_000);

  it("stop()：按安装逆序调 uninstall；一颗抛错不挡其余与解锁；unuse 过的不再调", async () => {
    const bed = await testbed("agents-plugin-", { start: false });
    opened.push({ bed });
    const calls: string[] = [];
    const un: Plugin = {
      id: "un",
      install: () => undefined,
      uninstall: () => {
        calls.push("un");
      },
    };
    const throwing: Plugin = {
      id: "throwing",
      install: () => undefined,
      uninstall: () => {
        calls.push("throwing");
        throw new Error("收尾炸了");
      },
    };
    const afterThrow: Plugin = {
      id: "after-throw",
      requires: ["throwing"],
      install: () => undefined,
      uninstall: () => {
        calls.push("after-throw");
      },
    };
    bed.app.use(un);
    bed.app.use(throwing);
    bed.app.use(afterThrow);
    await bed.app.start();
    await bed.app.unuse("un");
    calls.length = 0;

    await bed.app.stop();
    expect(calls).toEqual(["after-throw", "throwing"]);
    await expect(stat(bed.paths.appLockFile)).rejects.toThrow();

    await bed.app.stop();
    expect(calls).toEqual(["after-throw", "throwing"]);
  }, 30_000);

  it("settings / config / definitions 三颗：卸了字段就没了、重装回来照旧", async () => {
    const bed = await testbed("agents-plugin-", { start: false });
    opened.push({ bed });
    await bed.app.start();

    await bed.app.unuse("definitions");
    expect(bed.app.hasService("definitions")).toBe(false);
    expect(bed.app.definitions).toBeUndefined();
    await bed.app.install(new DefinitionsPlugin());
    expect(bed.app.definitions.list().map((one) => one.id)).toContain("default");

    await bed.app.unuse("config");
    expect(bed.app.hasService("config")).toBe(false);
    expect(bed.app.config).toBeUndefined();
    await bed.app.install(new ConfigPlugin());
    expect(bed.app.config.endpoint("test-endpoint")).toBeDefined();

    await bed.app.unuse("settings");
    expect(bed.app.hasService("settings")).toBe(false);
    expect(bed.app.settings).toBeUndefined();
    await bed.app.install(new SettingsPlugin());
    expect(bed.app.settings.read<string>("language")).toBe("en");
    expect(bed.app.translator.t("请选择交接方式")).toBe(en["请选择交接方式"]);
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
    expect(bed.app.serviceNames).toEqual([
      "store",
      "blobs",
      "assets",
      "settings",
      "config",
      "definitions",
      "forms",
      "models",
      "notices",
      "sessions",
      "workspaces",
      "credentials",
      "search",
      "handoff",
      "mcp",
      "trpc",
    ]);
    const url = bed.app.trpc.url;
    if (url === undefined) throw new Error("app.trpc 还没绑上端口");

    const { token } = bed.app.credentials.create("test");
    const { client, socket } = await connectHost(url, { token });
    one.close = () => socket.close();

    const hello = await client.host.initialize.query();
    expect(hello.modules).toEqual(bed.app.serviceNames);
    expect(hello.procedures).toContain("probe.ping");
    expect(hello.procedures).toContain("session.history");

    // 用户插件挂上来的路由不在静态的 hostApiRouter 里，走不带类型的那一个
    await expect(getUntypedClient(client).query("probe.ping", { text: "hi" })).resolves.toEqual({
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
