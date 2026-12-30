import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { getUntypedClient } from "@trpc/client";
import { afterEach, describe, expect, it } from "vitest";

import { App } from "../../app/App.js";
import { AutoRefreshPlugin } from "../auto-refresh/index.js";
import { TrpcPlugin } from "../trpc/index.js";
import { connectHost } from "../../server-client/hostClient.js";
import { MemoryBlobs } from "../memory-blobs/MemoryBlobs.js";
import { MemoryStore } from "../memory-store/MemoryStore.js";
import { pathsUnder, testSeed } from "../../../test/bed.js";
import type { UserPluginsListing } from "./UserPlugins.js";
import { hostRoutesOf } from "../trpc/router.js";
import { MemoryStorePlugin } from "../memory-store/index.js";
import { MemoryBlobsPlugin } from "../memory-blobs/index.js";
import { UserPluginsPlugin } from "./index.js";

declare global {
  var __halfwayHeard: boolean | undefined;
  var __pluginEvents: string[] | undefined;
}

const opened: {
  readonly app: App;
  readonly root: string;
  close?: () => Promise<void>;
}[] = [];

afterEach(async () => {
  for (const one of opened.splice(0)) {
    await one.close?.();
    await one.app.stop();
    await rm(one.root, { recursive: true, force: true });
  }
});

function fieldOf<T>(app: App, name: string): T | undefined {
  return (app as unknown as Record<string, T | undefined>)[name];
}

/** 预装服务全在（加 `without` 掉的与没装的可选插件）。 */
const PREINSTALLED_SERVICES = [
  "store",
  "blobs",
  "assets",
  "settings",
  "agents",
  "forms",
  "models",
  "notices",
  "sessions",
  "workspaces",
  "credentials",
  "search",
];

/** 测试台 `boot()` 装上的那些插件：预装（存储换成内存的）加自动刷新，最后是用户插件加载。 */
const FACTORY_IDS = [
  "settings",
  "agents",
  "search",
  "credentials",
  "asset",
  "form",
  "models",
  "notice",
  "session",
  "workspace",
  "memory-store",
  "memory-blobs",
  "auto-refresh",
  "user-plugins",
];

/** `boot()` 装完之后的全部服务名（预装那批加 `plugins`）。 */
const BOOTED_SERVICES = [...PREINSTALLED_SERVICES, "userPlugins"];

const factoryRows = FACTORY_IDS.map((id) => ({
  id,
  origin: "factory" as const,
  enabled: true,
  state: "installed" as const,
}));

function routeNamesOf(app: App): string[] {
  return hostRoutesOf(app).flatMap((table) => Object.keys(table));
}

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
  options: { root?: string; language?: "zh" | "en"; trpc?: boolean; userPlugins?: boolean } = {},
): Promise<Booted> {
  const dir = options.root ?? (await mkdtemp(join(tmpdir(), "agents-plugin-")));
  const paths = pathsUnder(dir);
  const warnings: string[] = [];
  const errors: string[] = [];
  const seed = testSeed();
  const app = new App({
    without: ["sqlite-store", "file-blobs"],
    paths,
    seed: { ...seed, settings: { ...seed.settings, language: options.language ?? "zh" } },
    log: {
      info: (line) => warnings.push(line),
      warn: (line) => warnings.push(line),
      error: (line) => errors.push(line),
    },
  });
  app.use(new MemoryStorePlugin(new MemoryStore()));
  app.use(new MemoryBlobsPlugin(new MemoryBlobs()));
  app.use(new AutoRefreshPlugin());
  if (options.trpc === true) {
    app.use(new TrpcPlugin({ host: "127.0.0.1", port: 0 }));
  }
  if (options.userPlugins !== false) app.use(new UserPluginsPlugin());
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
  app.smoke = { ping: () => "pong" };
  app.pipeline("unknownTool", async () => "这一档被用户插件拦下了");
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
  app.smokeRoute = { ok: true };
  app.routes.push({
    "smoke.ping": app.trpc.procedure
      .input(pass)
      .output(pass)
      .query(({ input }) => ({ echoed: input.text })),
  });
}
`;

describe("用户插件装进一台真根", () => {
  it("不装 `UserPluginsPlugin`：数据根里的插件一颗都不加载、`app.userPlugins` 是 undefined、`userPlugins.*` 路由不在 `app.routes` 里", async () => {
    const first = await boot();
    await putPlugin(first.pluginsDir, "smoke", { entry: "index.mjs" }, SMOKE);
    await first.app.stop();

    const { app } = await boot({ root: first.root, userPlugins: false });

    expect(app.installed()).not.toContain("smoke");
    expect(fieldOf(app, "smoke")).toBeUndefined();
    expect(app.settings.rows().some((row) => row.key === "smokeNote")).toBe(false);
    expect(app.userPlugins).toBeUndefined();
    expect(app.hasService("userPlugins")).toBe(false);
    expect(app.serviceNames).toEqual(PREINSTALLED_SERVICES);
    expect(app.routes.flatMap((table) => Object.keys(table))).not.toContain("userPlugins.list");
    expect(routeNamesOf(app)).not.toContain("userPlugins.list");
    expect(routeNamesOf(app)).toContain("session.history");
  }, 30_000);

  it("装上它：用户插件被加载、`userPlugins.list` 里它在出厂名单里、`unuse` 它把用户插件一并卸掉", async () => {
    const first = await boot();
    await putPlugin(first.pluginsDir, "smoke", { entry: "index.mjs" }, SMOKE);
    await first.app.stop();

    const { app } = await boot({ root: first.root });
    expect(fieldOf<{ ping(): string }>(app, "smoke")?.ping()).toBe("pong");
    expect(routeNamesOf(app)).toContain("userPlugins.list");

    expect(
      (await app.userPlugins.listing()).plugins.find((row) => row.id === "user-plugins"),
    ).toEqual({
      id: "user-plugins",
      origin: "factory",
      enabled: true,
      state: "installed",
    });
    await expect(app.userPlugins.setEnabled("user-plugins", false)).rejects.toMatchObject({
      category: "invalid-params",
      code: "plugin-not-toggleable",
    });

    await app.unuse("user-plugins");
    expect(app.installed()).not.toContain("smoke");
    expect(app.installed()).not.toContain("user-plugins");
    expect(fieldOf(app, "smoke")).toBeUndefined();
    expect(app.userPlugins).toBeUndefined();
    expect(app.serviceNames).toEqual(PREINSTALLED_SERVICES);
    expect(routeNamesOf(app)).not.toContain("userPlugins.list");
    expect(routeNamesOf(app)).toContain("session.history");
  }, 30_000);

  it("空数据根：盘上不出现 `plugins/`，一颗用户插件都没有，出厂照旧", async () => {
    const { app, pluginsDir, pluginsFile } = await boot();

    await expect(stat(pluginsDir)).rejects.toThrow();
    await expect(stat(pluginsFile)).rejects.toThrow();
    expect(app.serviceNames).toEqual(BOOTED_SERVICES);
    expect(routeNamesOf(app)).toContain("session.history");

    expect(await app.userPlugins.listing()).toEqual({ plugins: factoryRows });
  });

  it("放一颗进去：直接挂的服务字段在、`pipeline` 拦得下一条，`routes` 里没有它那一份", async () => {
    const first = await boot();
    await putPlugin(first.pluginsDir, "smoke", { entry: "index.mjs" }, SMOKE);
    await first.app.stop();

    const { app } = await boot({ root: first.root });

    expect(await app.pipelines.hooks().onUnknownTool?.({} as never)).toBe("这一档被用户插件拦下了");

    expect(fieldOf<{ ping(): string }>(app, "smoke")?.ping()).toBe("pong");
    expect(routeNamesOf(app)).not.toContain("smoke.ping");

    const note = app.settings.rows().find((row) => row.key === "smokeNote");
    expect(note?.value).toBe("a");
  }, 30_000);

  it("放一颗带路由的进去：`app.trpc.procedure` 建的那一条装上就过线调得到，握手报得出名字", async () => {
    const first = await boot({ trpc: true });
    await putPlugin(first.pluginsDir, "smoke-route", { entry: "index.mjs" }, SMOKE_ROUTE);
    await first.app.stop();

    const { app, root } = await boot({ root: first.root, trpc: true });

    expect(app.routes.flatMap((routes) => Object.keys(routes))).toContain("smoke.ping");

    const url = app.trpc.url;
    if (url === undefined) throw new Error("app.trpc 还没绑上端口");
    const { token } = await app.credentials.create("test");
    const { client, socket } = await connectHost(url, { token });
    opened[opened.length - 1]!.close = () => socket.close();

    const hello = await client.host.initialize.query();
    expect(hello.modules).toEqual([...PREINSTALLED_SERVICES, "trpc", "userPlugins"]);
    expect(hello.procedures).toContain("smoke.ping");

    // 用户插件挂上来的路由不在静态的 hostApiRouter 里，走不带类型的那一个
    await expect(getUntypedClient(client).query("smoke.ping", { text: "hi" })).resolves.toEqual({
      echoed: "hi",
    });
  }, 30_000);

  it("停用之后重启：那些都不在、宿主照常起来、`settings.json` 的值还在且被点名成未知键；再启用回来照旧", async () => {
    const first = await boot();
    await putPlugin(first.pluginsDir, "smoke", { entry: "index.mjs" }, SMOKE);
    await first.app.stop();

    const live = await boot({ root: first.root });

    await live.app.settings.write("smokeNote", "b");
    await live.app.userPlugins.setEnabled("smoke", false);
    expect(fieldOf(live.app, "smoke")).toBeUndefined();
    expect(live.app.pipelines.of("unknownTool")).toEqual([]);
    expect(live.app.settings.rows().some((row) => row.key === "smokeNote")).toBe(false);
    const plugins = live.app.userPlugins.listing().plugins;
    expect(plugins).toEqual([
      ...factoryRows,
      { id: "smoke", origin: "user", enabled: false, state: "disabled" },
    ]);
    expect(JSON.parse(await readFile(live.pluginsFile, "utf-8"))).toEqual({ disabled: ["smoke"] });
    await live.app.stop();

    const off = await boot({ root: first.root });
    expect(off.app.serviceNames).toEqual(BOOTED_SERVICES);
    expect(routeNamesOf(off.app)).not.toContain("smoke.ping");
    expect(off.app.pipelines.of("unknownTool")).toEqual([]);
    expect(off.app.settings.rows().some((row) => row.key === "smokeNote")).toBe(false);
    expect(() => off.app.settings.read("smokeNote")).toThrow(/is not registered/);

    expect(off.app.settings.rows().some((row) => row.key === "autoRefreshTools")).toBe(true);

    expect(await readFile(off.settingsFile, "utf-8")).toBe('{\n  "smokeNote": "b"\n}\n');
    expect(
      off.warnings.filter((line) => line.includes("smokeNote") && line.includes("是未知字段")),
    ).toHaveLength(1);

    const listed = off.app.userPlugins.listing();
    expect(listed.plugins.find((row) => row.id === "smoke")).toEqual({
      id: "smoke",
      origin: "user",
      enabled: false,
      state: "disabled",
    });
    await off.app.stop();

    const back = await boot({ root: first.root });
    await back.app.userPlugins.setEnabled("smoke", true);
    expect(JSON.parse(await readFile(back.pluginsFile, "utf-8"))).toEqual({ disabled: [] });
    expect(back.app.settings.read<string>("smokeNote")).toBe("b");
    await back.app.stop();

    const again = await boot({ root: first.root });
    expect(fieldOf<{ ping(): string }>(again.app, "smoke")?.ping()).toBe("pong");
    expect(await again.app.pipelines.hooks().onUnknownTool?.({} as never)).toBe(
      "这一档被用户插件拦下了",
    );
    expect(again.app.settings.read<string>("smokeNote")).toBe("b");
  }, 30_000);

  it("三种坏法：各自只让自己不装、其余插件与出厂照跑、宿主起来、日志与 `userPlugins.list` 点名", async () => {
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
  app.halfway = { ok: true };
  app.routes.push({ "halfway.ping": app.trpc.procedure.query(() => ({})) });
  app.pipeline("unknownTool", async () => "这一档不该留下");
  app.on("session.agentFailed", () => {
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
      "export default function install(app) { app.good = { ok: true }; }",
    );
    await first.app.stop();

    const { app, warnings } = await boot({ root: first.root, trpc: true });

    expect(app.serviceNames).toEqual([...PREINSTALLED_SERVICES, "trpc", "userPlugins"]);
    expect(app.settings.rows().some((row) => row.key === "autoRefreshTools")).toBe(true);

    expect("halfway" in app).toBe(false);
    expect(routeNamesOf(app)).not.toContain("halfway.ping");
    expect(app.pipelines.of("unknownTool")).toEqual([]);
    expect(app.rows.claims("session")).toEqual([]);
    expect(app.settings.rows().some((row) => row.key === "halfwayKey")).toBe(false);
    expect(app.sources.list().some((source) => source.id === "halfwaySource")).toBe(false);
    globalThis.__halfwayHeard = false;
    app.events.emit({ name: "session.agentFailed" });
    expect(globalThis.__halfwayHeard).toBe(false);

    const rows = (await app.userPlugins.listing()).plugins;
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
      expect(warnings.some((line) => line.startsWith(`插件「${id}」未安装：`))).toBe(true);
    }
  }, 30_000);

  it("setEnabled 的三种错：不是用户插件 / 是出厂插件 / 状态表坏了（一个字节都不写）", async () => {
    const first = await boot();
    await putPlugin(first.pluginsDir, "smoke", { entry: "index.mjs" }, SMOKE);
    await first.app.stop();

    const { app, pluginsFile } = await boot({ root: first.root });
    await expect(app.userPlugins.setEnabled("no-such", false)).rejects.toMatchObject({
      category: "not-found",
      code: "plugin-missing",
    });
    await expect(app.userPlugins.setEnabled("auto-refresh", false)).rejects.toMatchObject({
      category: "invalid-params",
      code: "plugin-not-toggleable",
    });

    await expect(readFile(pluginsFile, "utf-8")).rejects.toThrow();
    await app.stop();

    await writeFile(pluginsFile, "{ not json");
    const broken = await boot({ root: first.root });
    expect(broken.app.serviceNames).toEqual(BOOTED_SERVICES);
    const brokenListing = await broken.app.userPlugins.listing();
    expect(brokenListing.plugins.find((row) => row.id === "smoke")).toEqual({
      id: "smoke",
      origin: "user",
      enabled: false,
      state: "failed",
    });
    expect(brokenListing.stateError).toContain(`「${pluginsFile}」不是有效的 JSON`);

    expect(broken.errors.some((line) => line.includes(`没有任何用户插件被安装`))).toBe(true);
    expect(broken.errors.some((line) => line.includes(`「${pluginsFile}」不是有效的 JSON`))).toBe(
      true,
    );
    await expect(broken.app.userPlugins.setEnabled("smoke", true)).rejects.toMatchObject({
      category: "invalid-params",
      code: "config-unreadable",
    });
    expect(await readFile(pluginsFile, "utf-8")).toBe("{ not json");
  }, 30_000);

  it("`userPlugins.list` 的 `reason` 与日志那一行都跟着宿主的语言走（zh / en 各起一次）", async () => {
    const first = await boot();

    await mkdir(join(first.pluginsDir, "no-manifest"), { recursive: true });
    await first.app.stop();

    const zh = await boot({ root: first.root, language: "zh" });
    expect(
      (await zh.app.userPlugins.listing()).plugins.find((row) => row.id === "no-manifest")?.reason,
    ).toBe("插件「no-manifest」未安装：该目录中没有 plugin.json");
    expect(zh.warnings).toContain("插件「no-manifest」未安装：该目录中没有 plugin.json");
    await zh.app.stop();

    const en = await boot({ root: first.root, language: "en" });
    expect(
      (await en.app.userPlugins.listing()).plugins.find((row) => row.id === "no-manifest")?.reason,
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
    const one = await app.userPlugins.listing();
    expect(one.plugins.filter((row) => row.origin === "user")).toEqual([]);
    expect(one.stateError).toBe(
      `「${pluginsFile}」的结构不符合要求：应为 { "disabled": ["id", …] }`,
    );

    expect(errors).toContain(
      `没有任何用户插件被安装：「${pluginsFile}」的结构不符合要求：应为 { "disabled": ["id", …] }`,
    );
  }, 30_000);

  it("不认识的 id 留在状态表里：开关别的插件时原样带回去（不删、不改写）", async () => {
    const first = await boot();
    await putPlugin(first.pluginsDir, "smoke", { entry: "index.mjs" }, SMOKE);
    await writeFile(first.pluginsFile, `${JSON.stringify({ disabled: ["gone"] }, null, 2)}\n`);
    await first.app.stop();

    const { app, pluginsFile } = await boot({ root: first.root });

    expect((await app.userPlugins.listing()).plugins.map((row) => row.id)).toEqual([
      ...FACTORY_IDS,
      "smoke",
    ]);
    await app.userPlugins.setEnabled("smoke", false);
    expect(JSON.parse(await readFile(pluginsFile, "utf-8"))).toEqual({
      disabled: ["gone", "smoke"],
    });
  }, 30_000);

  it("setEnabled 即时生效：停用立刻卸掉字段/管线/设置，启用立刻从盘上装回来", async () => {
    const first = await boot();
    await putPlugin(first.pluginsDir, "smoke", { entry: "index.mjs" }, SMOKE);
    await first.app.stop();

    const { app } = await boot({ root: first.root });
    expect(fieldOf<{ ping(): string }>(app, "smoke")?.ping()).toBe("pong");

    await app.userPlugins.setEnabled("smoke", false);
    expect(fieldOf(app, "smoke")).toBeUndefined();
    expect(app.pipelines.of("unknownTool")).toEqual([]);
    expect(app.settings.rows().some((row) => row.key === "smokeNote")).toBe(false);
    expect((await app.userPlugins.listing()).plugins.find((row) => row.id === "smoke")).toEqual({
      id: "smoke",
      origin: "user",
      enabled: false,
      state: "disabled",
    });

    await app.userPlugins.setEnabled("smoke", true);
    expect((await app.userPlugins.listing()).plugins.find((row) => row.id === "smoke")).toEqual({
      id: "smoke",
      origin: "user",
      enabled: true,
      state: "installed",
    });
    expect(fieldOf<{ ping(): string }>(app, "smoke")?.ping()).toBe("pong");
    expect(app.pipelines.of("unknownTool")).toHaveLength(1);
    expect(app.settings.rows().some((row) => row.key === "smokeNote")).toBe(true);
  }, 30_000);

  it("setEnabled 禁用被依赖的插件：按依赖拒绝不改盘；启用时缺依赖进 failed/reason", async () => {
    const first = await boot();
    await putPlugin(
      first.pluginsDir,
      "base",
      { entry: "index.mjs" },
      "export default function install(app) { app.baseSvc = { ok: true }; }",
    );
    await putPlugin(
      first.pluginsDir,
      "dep",
      { entry: "index.mjs", requires: ["base"] },
      "export default function install(app) { app.depSvc = { ok: true }; }",
    );
    await first.app.stop();

    const { app, pluginsFile } = await boot({ root: first.root });
    expect(fieldOf(app, "baseSvc")).toEqual({ ok: true });
    await expect(app.userPlugins.setEnabled("base", false)).rejects.toMatchObject({
      category: "invalid-params",
      code: "plugin-in-use",
      message: "不能卸载插件「base」：「dep」依赖它",
    });
    expect(fieldOf(app, "baseSvc")).toEqual({ ok: true });
    await expect(readFile(pluginsFile, "utf-8")).rejects.toThrow();

    await app.userPlugins.setEnabled("dep", false);
    expect(fieldOf(app, "depSvc")).toBeUndefined();
    await app.userPlugins.setEnabled("base", false);
    expect(fieldOf(app, "baseSvc")).toBeUndefined();

    await app.userPlugins.setEnabled("dep", true);
    expect((await app.userPlugins.listing()).plugins.find((row) => row.id === "dep")).toEqual({
      id: "dep",
      origin: "user",
      enabled: true,
      state: "failed",
      reason:
        "插件「dep」未安装：它依赖的插件「base」未安装（当前层级没有该插件、已被禁用，或加载失败）",
    });
    expect(fieldOf(app, "depSvc")).toBeUndefined();
  }, 30_000);

  it("setEnabled 启用失败：坏入口 / 装到一半抛了只记 failed/reason，不抛半截", async () => {
    const first = await boot();
    await putPlugin(
      first.pluginsDir,
      "bad-entry",
      { entry: "index.mjs" },
      "export default function install( {",
    );
    await putPlugin(
      first.pluginsDir,
      "bad-install",
      { entry: "index.mjs" },
      "export default function install() { throw new Error('装到一半抛了'); }",
    );
    await writeFile(first.pluginsFile, JSON.stringify({ disabled: ["bad-entry", "bad-install"] }));
    await first.app.stop();

    const { app } = await boot({ root: first.root });
    await app.userPlugins.setEnabled("bad-entry", true);
    await app.userPlugins.setEnabled("bad-install", true);
    const rows = (await app.userPlugins.listing()).plugins;
    expect(rows.find((row) => row.id === "bad-entry")).toMatchObject({ state: "failed" });
    expect(rows.find((row) => row.id === "bad-entry")?.reason).toContain("无法加载入口");
    expect(rows.find((row) => row.id === "bad-install")).toMatchObject({
      state: "failed",
      enabled: true,
      reason: "插件「bad-install」未安装：装到一半抛了",
    });
  }, 30_000);

  it("userPlugins.reload：新增装上、改文件重装（模块不复用旧实例）、删掉卸下", async () => {
    const first = await boot();
    const dir = first.pluginsDir;
    const versioned = (text: string): string =>
      `export default function install(app) { app.smoke = { ping: () => ${JSON.stringify(text)} }; }`;
    await putPlugin(dir, "smoke", { entry: "index.mjs" }, versioned("v1"));
    await first.app.stop();

    const { app } = await boot({ root: first.root });
    expect(fieldOf<{ ping(): string }>(app, "smoke")?.ping()).toBe("v1");

    await putPlugin(
      dir,
      "extra",
      { entry: "index.mjs" },
      "export default function install(app) { app.extra = { ok: 1 }; }",
    );
    await putPlugin(dir, "smoke", { entry: "index.mjs" }, versioned("v2"));
    const added = await app.userPlugins.reload();
    expect(fieldOf<{ ping(): string }>(app, "smoke")?.ping()).toBe("v2");
    expect(fieldOf<{ ok: number }>(app, "extra")).toEqual({ ok: 1 });
    expect(added.plugins.filter((row) => row.origin === "user").map((row) => row.id)).toEqual([
      "extra",
      "smoke",
    ]);

    await rm(join(dir, "smoke"), { recursive: true, force: true });
    const removed = await app.userPlugins.reload();
    expect(fieldOf(app, "smoke")).toBeUndefined();
    expect(fieldOf<{ ok: number }>(app, "extra")).toEqual({ ok: 1 });
    expect(removed.plugins.filter((row) => row.origin === "user").map((row) => row.id)).toEqual([
      "extra",
    ]);
  }, 30_000);

  it("userPlugins.reload：依赖链逆序卸再按依赖顺序装回；坏入口只让自己失败", async () => {
    const first = await boot();
    const dir = first.pluginsDir;
    const baseSrc = (text: string): string =>
      `export default function install(app) { app.baseSvc = { name: ${JSON.stringify(text)} }; }`;
    await putPlugin(dir, "base", { entry: "index.mjs" }, baseSrc("v1"));
    await putPlugin(
      dir,
      "dep",
      { entry: "index.mjs", requires: ["base"] },
      "export default function install(app) { app.depSvc = { ok: true }; }",
    );
    await first.app.stop();

    const { app } = await boot({ root: first.root });
    await putPlugin(dir, "base", { entry: "index.mjs" }, baseSrc("v2"));
    await putPlugin(dir, "bad-entry", { entry: "index.mjs" }, "export default function install( {");
    const listed = await app.userPlugins.reload();

    expect(fieldOf<{ name: string }>(app, "baseSvc")).toEqual({ name: "v2" });
    expect(fieldOf(app, "depSvc")).toEqual({ ok: true });
    expect(listed.plugins.find((row) => row.id === "base")).toMatchObject({
      origin: "user",
      state: "installed",
    });
    expect(listed.plugins.find((row) => row.id === "dep")).toMatchObject({
      origin: "user",
      state: "installed",
    });
    expect(listed.plugins.find((row) => row.id === "bad-entry")).toMatchObject({ state: "failed" });
  }, 30_000);

  it("userPlugins.reload 路由：握手列得出来，线上调用返回最新清单", async () => {
    const first = await boot({ trpc: true });
    await putPlugin(first.pluginsDir, "smoke", { entry: "index.mjs" }, SMOKE);
    await first.app.stop();

    const { app } = await boot({ root: first.root, trpc: true });
    const url = app.trpc.url;
    if (url === undefined) throw new Error("app.trpc 还没绑上端口");
    const { token } = await app.credentials.create("test");
    const { client, socket } = await connectHost(url, { token });
    opened[opened.length - 1]!.close = () => socket.close();

    const hello = await client.host.initialize.query();
    expect(hello.procedures).toContain("userPlugins.reload");

    await putPlugin(
      first.pluginsDir,
      "extra",
      { entry: "index.mjs" },
      "export default function install(app) { app.extra = { ok: 1 }; }",
    );
    const listed = await client.userPlugins.reload.mutate();
    expect(listed.plugins.map((row) => row.id)).toContain("extra");
    expect(fieldOf(app, "extra")).toEqual({ ok: 1 });
  }, 30_000);

  it("盘上插件的 install（含起服务）/ uninstall：启动时装、停用卸、启用重装、重载先卸再装、stop 卸自己", async () => {
    const events: string[] = [];
    globalThis.__pluginEvents = events;
    const source = (version: string): string => `
export default {
  async install(app) {
    app.smoke = { version: ${JSON.stringify(version)} };
    await Promise.resolve();
    globalThis.__pluginEvents.push("install:${version}");
  },
  async uninstall() { globalThis.__pluginEvents.push("uninstall:${version}"); },
};
`;
    const first = await boot();
    await putPlugin(first.pluginsDir, "smoke", { entry: "index.mjs" }, source("v1"));
    await first.app.stop();
    expect(events).toEqual([]);

    const { app } = await boot({ root: first.root });
    expect(events).toEqual(["install:v1"]);

    await app.userPlugins.setEnabled("smoke", false);
    expect(events).toEqual(["install:v1", "uninstall:v1"]);
    expect(fieldOf(app, "smoke")).toBeUndefined();

    await putPlugin(first.pluginsDir, "smoke", { entry: "index.mjs" }, source("v2"));
    await app.userPlugins.setEnabled("smoke", true);
    expect(events).toEqual(["install:v1", "uninstall:v1", "install:v2"]);
    expect(fieldOf<{ version: string }>(app, "smoke")).toEqual({ version: "v2" });

    await app.userPlugins.reload();
    expect(events).toEqual([
      "install:v1",
      "uninstall:v1",
      "install:v2",
      "uninstall:v2",
      "install:v2",
    ]);

    await app.stop();
    expect(events).toEqual([
      "install:v1",
      "uninstall:v1",
      "install:v2",
      "uninstall:v2",
      "install:v2",
      "uninstall:v2",
    ]);
  }, 30_000);

  it("启用的盘上插件 install 异步抛错：挂上的字段也撤掉、行记 failed/reason（不抛半截）", async () => {
    const first = await boot();
    await putPlugin(
      first.pluginsDir,
      "bad-async",
      { entry: "index.mjs" },
      "export default { async install(app) { app.badSvc = { ok: 1 }; await Promise.resolve(); throw new Error('装到一半抛了'); } };",
    );
    await writeFile(first.pluginsFile, JSON.stringify({ disabled: ["bad-async"] }));
    await first.app.stop();

    const { app } = await boot({ root: first.root });
    await app.userPlugins.setEnabled("bad-async", true);
    expect(fieldOf(app, "badSvc")).toBeUndefined();
    expect((await app.userPlugins.listing()).plugins.find((row) => row.id === "bad-async")).toEqual(
      {
        id: "bad-async",
        origin: "user",
        enabled: true,
        state: "failed",
        reason: "插件「bad-async」未安装：装到一半抛了",
      },
    );
  }, 30_000);
});
