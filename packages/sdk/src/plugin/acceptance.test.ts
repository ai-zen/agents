import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { App } from "../app/App.js";
import { autoRefresh } from "../plugins/auto-refresh/index.js";
import { trpcServe } from "../plugins/trpc/index.js";
import { listen, type Listening } from "../plugins/trpc/listen.js";
import { connectHost, hostTransportOf } from "../server-client/hostClient.js";
import { hostApiOf } from "../server-client/hostApi.js";
import { wsServe } from "../server/ws.js";
import { MemoryBlobs } from "../store/MemoryBlobs.js";
import { MemoryStore } from "../store/MemoryStore.js";
import { pathsUnder, testSeed } from "../../test/bed.js";
import type { PluginsListing } from "./Plugins.js";

declare global {
  var __halfwayHeard: boolean | undefined;
}

const opened: {
  readonly app: App;
  readonly root: string;
  listening?: Listening;
  close?: () => Promise<void>;
}[] = [];

afterEach(async () => {
  for (const one of opened.splice(0)) {
    await one.close?.();
    await one.listening?.close();
    await one.app.stop();
    await rm(one.root, { recursive: true, force: true });
  }
});

interface Booted {
  readonly root: string;
  readonly app: App;
  readonly pluginsDir: string;
  readonly settingsFile: string;
  readonly pluginsFile: string;
  readonly warnings: string[];
  readonly errors: string[];
}

async function boot(
  options: { root?: string; language?: "zh" | "en"; trpc?: boolean } = {},
): Promise<Booted> {
  const dir = options.root ?? (await mkdtemp(join(tmpdir(), "agents-plugin-")));
  const paths = pathsUnder(dir);
  const warnings: string[] = [];
  const errors: string[] = [];
  const seed = testSeed();
  const app = new App({
    store: new MemoryStore(),
    blobs: new MemoryBlobs(),
    paths,
    seed: { ...seed, config: { ...seed.config, language: options.language ?? "zh" } },
    serve: wsServe(),
    log: { warn: (line) => warnings.push(line), error: (line) => errors.push(line) },
  });
  app.use(autoRefresh);
  if (options.trpc === true) {
    app.use(trpcServe({ host: "127.0.0.1", port: 0, requestShutdown: () => {} }));
  }
  opened.push({ app, root: dir });
  await app.start();
  return {
    root: dir,
    app,
    pluginsDir: paths.pluginsDir,
    settingsFile: paths.settingsFile,
    pluginsFile: paths.pluginsFile,
    warnings,
    errors,
  };
}

async function putPlugin(
  pluginsDir: string,
  id: string,
  manifest: Record<string, unknown>,
  entry: string,
): Promise<void> {
  const dir = join(pluginsDir, id);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "plugin.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  await writeFile(join(dir, String(manifest["entry"])), entry);
}

const SMOKE = `
export default function install(app) {
  app.provide("smoke", () => ({ ping: () => "pong" }));
  app.pipeline("unknownTool").use(async () => "这一档被用户插件拦下了");
  app.settings.register({
    key: "smokeNote",
    type: "string",
    values: ["a", "b"],
    default: "a",
    label: "用户插件登记的那个字段",
  });
}
`;

const SMOKE_ROUTE = `
const pass = {
  parse: (value) => value,
  safeParse: (value) => ({ success: true, data: value }),
};

export default function install(app) {
  app.provide("smokeRoute", () => ({ ok: true }));
  app.routes.push({
    "smoke.ping": app.trpc.procedure
      .input(pass)
      .output(pass)
      .query(({ input }) => ({ echoed: input.text })),
  });
}
`;

describe("用户插件装进一台真根", () => {
  it("空数据根：盘上不出现 `plugins/`，一颗用户插件都没有，出厂照旧", async () => {
    const { app, pluginsDir, pluginsFile } = await boot();

    await expect(stat(pluginsDir)).rejects.toThrow();
    await expect(stat(pluginsFile)).rejects.toThrow();
    expect(app.modules.names()).toEqual([]);
    expect(app.routes).toEqual([]);

    expect(await app.plugins.listing()).toEqual({
      plugins: [{ id: "auto-refresh", origin: "factory", enabled: true, state: "installed" }],
    });
  });

  it("放一颗进去：`provide` 挂得上服务、`pipeline` 拦得下一条，`routes` 里没有它那一份", async () => {
    const first = await boot();
    await putPlugin(first.pluginsDir, "smoke", { entry: "index.mjs" }, SMOKE);
    await first.app.stop();

    const { app } = await boot({ root: first.root });

    expect(await app.pipelines.hooks().onUnknownTool?.({} as never)).toBe("这一档被用户插件拦下了");

    expect(app.modules.names()).toEqual(["smoke"]);
    expect(app.routes).toEqual([]);

    const note = app.settings.rows().find((row) => row.key === "smokeNote");
    expect(note?.value).toBe("a");
  }, 30_000);

  it("放一颗带路由的进去：`app.trpc.procedure` 建的那一条装上就过线调得到，握手报得出名字", async () => {
    const first = await boot({ trpc: true });
    await putPlugin(first.pluginsDir, "smoke-route", { entry: "index.mjs" }, SMOKE_ROUTE);
    await first.app.stop();

    const { app, root } = await boot({ root: first.root, trpc: true });

    expect(app.routes.flatMap((routes) => Object.keys(routes))).toEqual(["smoke.ping"]);

    const listening = await listen({
      app,
      host: "127.0.0.1",
      port: 0,
      discoveryFile: `${root}/host.json`,
      version: "0.0.0-test",
      dataRoot: root,
    });
    opened[opened.length - 1]!.listening = listening;
    const { token } = app.credentials.create("test");
    const connection = await connectHost(listening.url, { token });
    opened[opened.length - 1]!.close = () => connection.close();
    const transport = hostTransportOf(connection);

    const hello = (await transport.query("host.initialize", undefined)) as {
      modules: string[];
      procedures: string[];
    };
    expect(hello.modules).toEqual(["trpc", "smokeRoute"]);
    expect(hello.procedures).toContain("smoke.ping");

    const api = hostApiOf(transport, app.routes) as unknown as Record<
      string,
      { query: (input: unknown) => Promise<unknown> }
    >;
    await expect(api["smoke.ping"].query({ text: "hi" })).resolves.toEqual({ echoed: "hi" });
  }, 30_000);

  it("停用之后重启：那些都不在、宿主照常起来、`settings.json` 的值还在且被点名成未知键；再启用回来照旧", async () => {
    const first = await boot();
    await putPlugin(first.pluginsDir, "smoke", { entry: "index.mjs" }, SMOKE);
    await first.app.stop();

    const live = await boot({ root: first.root });

    await live.app.settings.write("smokeNote", "b");
    await live.app.plugins.setEnabled("smoke", false);
    const plugins = live.app.plugins.listing().plugins;
    expect(plugins).toEqual([
      { id: "auto-refresh", origin: "factory", enabled: true, state: "installed" },
      { id: "smoke", origin: "user", enabled: false, state: "installed" },
    ]);
    expect(JSON.parse(await readFile(live.pluginsFile, "utf-8"))).toEqual({ disabled: ["smoke"] });
    await live.app.stop();

    const off = await boot({ root: first.root });
    expect(off.app.modules.names()).toEqual([]);
    expect(off.app.routes).toEqual([]);
    expect(off.app.pipelines.of("unknownTool")).toEqual([]);
    expect(off.app.settings.rows().some((row) => row.key === "smokeNote")).toBe(false);
    expect(() => off.app.settings.read("smokeNote")).toThrow(/未注册/);

    expect(off.app.settings.rows().some((row) => row.key === "autoRefreshTools")).toBe(true);

    expect(await readFile(off.settingsFile, "utf-8")).toBe('{\n  "smokeNote": "b"\n}\n');
    expect(
      off.warnings.filter((line) => line.includes("smokeNote") && line.includes("unknown field")),
    ).toHaveLength(1);

    const listed = off.app.plugins.listing();
    expect(listed.plugins.find((row) => row.id === "smoke")).toEqual({
      id: "smoke",
      origin: "user",
      enabled: false,
      state: "disabled",
    });
    await off.app.stop();

    const back = await boot({ root: first.root });
    await back.app.plugins.setEnabled("smoke", true);
    expect(JSON.parse(await readFile(back.pluginsFile, "utf-8"))).toEqual({ disabled: [] });
    await back.app.stop();

    const again = await boot({ root: first.root });
    expect(again.app.modules.names()).toEqual(["smoke"]);
    expect(again.app.routes).toEqual([]);
    expect(await again.app.pipelines.hooks().onUnknownTool?.({} as never)).toBe(
      "这一档被用户插件拦下了",
    );
    expect(again.app.settings.read<string>("smokeNote")).toBe("b");
  }, 30_000);

  it("三种坏法：各自只让自己不装、其余插件与出厂照跑、宿主起来、日志与 `plugins.list` 点名", async () => {
    const first = await boot();
    const dir = first.pluginsDir;

    await putPlugin(dir, "bad-entry", { entry: "index.mjs" }, "export default function install( {");

    await putPlugin(
      dir,
      "bad-install",
      { entry: "index.mjs" },
      `
const source = { id: "halfwaySource", discover: async () => {}, candidates: () => [], instantiate: () => [] };

export default function install(app) {
  app.provide("halfway", () => ({ ok: true }));
  app.routes.push({ "halfway.ping": app.trpc.procedure.query(() => ({})) });
  app.pipeline("unknownTool").use(async () => "这一档不该留下");
  app.on("agent.failed", () => {
    globalThis.__halfwayHeard = true;
  });
  app.rows.claim("session", { key: "halfway", fold: () => ({}) });
  app.settings.register({ key: "halfwayKey", type: "boolean", default: false, label: "不该留下的那个字段" });
  app.sources.register(source);
  throw new Error("装到一半抛了");
}
`,
    );

    await putPlugin(
      dir,
      "needs-ghost",
      { entry: "index.mjs", requires: ["ghost"] },
      "export default function install() {}",
    );
    await putPlugin(
      dir,
      "ring-a",
      { entry: "index.mjs", requires: ["ring-b"] },
      "export default function install() {}",
    );
    await putPlugin(
      dir,
      "ring-b",
      { entry: "index.mjs", requires: ["ring-a"] },
      "export default function install() {}",
    );

    await putPlugin(
      dir,
      "auto-refresh",
      { entry: "index.mjs" },
      "export default function install() {}",
    );

    await putPlugin(
      dir,
      "good",
      { entry: "index.mjs" },
      'export default function install(app) { app.provide("good", () => ({ ok: true })); }',
    );
    await first.app.stop();

    const { app, warnings } = await boot({ root: first.root, trpc: true });

    expect(app.modules.names()).toEqual(["trpc", "good"]);
    expect(app.routes).toEqual([]);
    expect(app.settings.rows().some((row) => row.key === "autoRefreshTools")).toBe(true);

    expect(app.has("halfway")).toBe(false);
    expect(app.routes).toEqual([]);
    expect(app.pipelines.of("unknownTool")).toEqual([]);
    expect(app.rows.claims("session")).toEqual([]);
    expect(app.settings.rows().some((row) => row.key === "halfwayKey")).toBe(false);
    expect(app.sources.list().some((source) => source.id === "halfwaySource")).toBe(false);
    globalThis.__halfwayHeard = false;
    app.events.emit({ name: "agent.failed" });
    expect(globalThis.__halfwayHeard).toBe(false);

    const rows = (await app.plugins.listing()).plugins;
    const failed = (id: string) => rows.find((row) => row.id === id && row.origin === "user");
    expect(failed("good")).toEqual({
      id: "good",
      origin: "user",
      enabled: true,
      state: "installed",
    });
    expect(failed("bad-entry")?.reason).toContain("无法加载入口");
    expect(failed("bad-entry")?.reason).toContain(join(first.pluginsDir, "bad-entry"));
    expect(failed("bad-install")?.reason).toBe("插件「bad-install」未安装：装到一半抛了");
    expect(failed("needs-ghost")?.reason).toContain("它依赖的插件「ghost」未安装");
    expect(failed("ring-a")?.reason).toContain("它依赖的插件「ring-b」未安装");
    expect(failed("ring-b")?.reason).toContain("它依赖的插件「ring-a」未安装");
    expect(failed("auto-refresh")?.reason).toContain("该 id 已是出厂插件");

    for (const id of ["bad-entry", "bad-install", "needs-ghost", "ring-a", "ring-b"]) {
      expect(warnings.some((line) => line.startsWith(`Plugin "${id}" was not installed:`))).toBe(
        true,
      );
    }
  }, 30_000);

  it("setEnabled 的三种错：不是用户插件 / 是出厂插件 / 状态表坏了（一个字节都不写）", async () => {
    const first = await boot();
    await putPlugin(first.pluginsDir, "smoke", { entry: "index.mjs" }, SMOKE);
    await first.app.stop();

    const { app, pluginsFile } = await boot({ root: first.root });
    await expect(app.plugins.setEnabled("no-such", false)).rejects.toMatchObject({
      category: "not-found",
      code: "plugin-missing",
    });
    await expect(app.plugins.setEnabled("auto-refresh", false)).rejects.toMatchObject({
      category: "invalid-params",
      code: "plugin-not-toggleable",
    });

    await expect(readFile(pluginsFile, "utf-8")).rejects.toThrow();
    await app.stop();

    await writeFile(pluginsFile, "{ not json");
    const broken = await boot({ root: first.root });
    expect(broken.app.modules.names()).toEqual([]);
    const brokenListing = await broken.app.plugins.listing();
    expect(brokenListing.plugins.find((row) => row.id === "smoke")).toEqual({
      id: "smoke",
      origin: "user",
      enabled: false,
      state: "failed",
    });
    expect(brokenListing.stateError).toContain(`「${pluginsFile}」不是有效的 JSON`);

    expect(broken.errors.some((line) => line.includes(`No user plugin was installed`))).toBe(true);
    expect(broken.errors.some((line) => line.includes(`"${pluginsFile}" is not valid JSON`))).toBe(
      true,
    );
    await expect(broken.app.plugins.setEnabled("smoke", true)).rejects.toMatchObject({
      category: "invalid-params",
      code: "config-unreadable",
    });
    expect(await readFile(pluginsFile, "utf-8")).toBe("{ not json");
  }, 30_000);

  it("`plugins.list` 的 `reason` 跟着宿主的语言走（zh / en 各起一次），日志那一行两趟都是英文", async () => {
    const first = await boot();

    await mkdir(join(first.pluginsDir, "no-manifest"), { recursive: true });
    await first.app.stop();

    const zh = await boot({ root: first.root, language: "zh" });
    expect(
      (await zh.app.plugins.listing()).plugins.find((row) => row.id === "no-manifest")?.reason,
    ).toBe("插件「no-manifest」未安装：该目录中没有 plugin.json");
    expect(zh.warnings).toContain(
      'Plugin "no-manifest" was not installed: this directory has no plugin.json',
    );
    await zh.app.stop();

    const en = await boot({ root: first.root, language: "en" });
    expect(
      (await en.app.plugins.listing()).plugins.find((row) => row.id === "no-manifest")?.reason,
    ).toBe('Plugin "no-manifest" was not installed: this directory has no plugin.json');

    expect(en.warnings).toContain(
      'Plugin "no-manifest" was not installed: this directory has no plugin.json',
    );
  }, 30_000);

  it("目录里一颗用户插件都没有时，坏掉的 `plugins.json` 仍然被说出来（顶层 `stateError`）", async () => {
    const first = await boot();

    await writeFile(first.pluginsFile, `${JSON.stringify({})}\n`);
    await first.app.stop();

    const { app, pluginsDir, pluginsFile, errors } = await boot({ root: first.root });

    await expect(stat(pluginsDir)).rejects.toThrow();
    const one = await app.plugins.listing();
    expect(one.plugins.filter((row) => row.origin === "user")).toEqual([]);
    expect(one.stateError).toBe(
      `「${pluginsFile}」的结构不符合要求：应为 { "disabled": ["id", …] }`,
    );

    expect(errors).toContain(
      `No user plugin was installed: "${pluginsFile}" has an invalid structure: expected { "disabled": ["id", …] }`,
    );
  }, 30_000);

  it("不认识的 id 留在状态表里：开关别的插件时原样带回去（不删、不改写）", async () => {
    const first = await boot();
    await putPlugin(first.pluginsDir, "smoke", { entry: "index.mjs" }, SMOKE);
    await writeFile(first.pluginsFile, `${JSON.stringify({ disabled: ["gone"] }, null, 2)}\n`);
    await first.app.stop();

    const { app, pluginsFile } = await boot({ root: first.root });

    expect((await app.plugins.listing()).plugins.map((row) => row.id)).toEqual([
      "auto-refresh",
      "smoke",
    ]);
    await app.plugins.setEnabled("smoke", false);
    expect(JSON.parse(await readFile(pluginsFile, "utf-8"))).toEqual({
      disabled: ["gone", "smoke"],
    });
  }, 30_000);
});
