/**
 * 用户插件那一层的验收（`TRD.md` §6.6、`TODO.md` 第一节第 10 条那三条）：一颗放进去就生效，停用之后
 * 全都不在、再启用回来照旧，坏的那几颗不挡宿主起来并点名。
 *
 * 判据为什么是这几条 —— 每一条对着一件会静默错掉的事：
 *
 * - **放进去就生效**：插件 `pipeline` 拦一条与 `routes.register` 多一条过程都得真的过线，不然「装上
 *   了」只是 `rows()` 里一行绿字；
 * - **停用＝不 install**：它登记的模块 / 过程 / 中间件 / 订阅 / 行格 / 设置 / 来源全都不存在，而
 *   宿主照常起来、它写在 `settings.json` 里的值还在（按未知键点名一次）—— 停用不是删除；
 * - **坏的不挡宿主**：清单、入口、`install` 抛、缺依赖、成环、登记撞名，六种各自只让那一颗不装，
 *   其余插件与出厂照跑；装到一半的登记撤干净（不撤就是半颗插件留在根上）。
 *
 * 台面是一台真 `App`（`start()` 真的跑过：播种、装用户插件、读偏好与定义），起服务那一条走真 ws。
 */
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { App } from "../app/App.js";
import { coreHandlers, coreProcedures } from "../link/coreProcedures.js";
import { autoRefresh } from "../plugins/auto-refresh/index.js";
import { listen, type Listening } from "../server/trpc.js";
import { connectHost, hostTransportOf } from "../server-client/hostClient.js";
import { hostApiOf } from "../server-client/hostApi.js";
import { wsServe } from "../server/ws.js";
import { MemoryBlobs } from "../store/MemoryBlobs.js";
import { MemoryStore } from "../store/MemoryStore.js";
import { pathsUnder, testSeed } from "../../test/bed.js";
import type { PluginsListing } from "./Plugins.js";
import { pluginsHandlers } from "./procedures.js";

declare global {
  /** 那颗坏插件的 `on("agent.failed", …)` 处理器跑没跑过：回滚掉之后它不该再被叫到 */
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

/**
 * 起一台宿主（同一个 `root` 给两次就是「重启」）：装出厂那一颗 `auto-refresh`（它登记自己那一格设置
 * `autoRefreshTools`）—— 用户插件坏掉时它照旧登记，那就是「出厂照跑」的读数。
 *
 * `language` 是这台宿主说的语言（出厂 `config.language`）：三五条用例要盯的是中文那一句成品话，
 * 两条盯语种的各给一次 `zh` / `en`（`plugins.list` 的 `reason` 跟它走，日志那一行不跟）。
 */
async function boot(options: { root?: string; language?: "zh" | "en" } = {}): Promise<Booted> {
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
  app.install(autoRefresh);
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

/** `plugins.list` 交回的那一份：这一笔的读数几乎都从它取 */
async function listing(app: App): Promise<PluginsListing> {
  return await pluginsHandlers(app)["plugins.list"](undefined, { app });
}

/** 往插件那一层放一颗：一个目录、一份 `plugin.json`、一个入口 */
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

/**
 * 一颗正经的用户插件：`provide` / `routes.register` / `pipeline` / `settings.register` 各用一次。
 *
 * 过程表那两份 schema：数据根里的插件拿不到宿主捆进去的依赖（自带 `node_modules` 的插件当然可以
 * 直接用 zod），所以这里写一个最小的一份 —— 路由器那一侧用 `parse`，客户端那一侧（`hostApiOf`）
 * 用 `safeParse`，两个方法各一处。
 */
const SMOKE = `
const pass = {
  parse: (value) => value,
  safeParse: (value) => ({ success: true, data: value }),
};
const table = {
  "smoke.ping": { kind: "query", input: pass, output: pass },
};

export default function install(app) {
  app.provide("smoke", () => ({ ping: () => "pong" }));
  app.routes.register(table, { "smoke.ping": ({ text }) => ({ echoed: text }) });
  app.pipeline("unknownTool").use(async () => "这一档被用户插件拦下了");
  app.settings.register({
    key: "smokeNote",
    type: "string",
    values: ["a", "b"],
    default: "a",
    label: "用户插件登记的那一格",
  });
}
`;

describe("用户插件装进一台真根", () => {
  it("空数据根：盘上不出现 `plugins/`，一颗用户插件都没有，出厂照旧", async () => {
    const { app, pluginsDir, pluginsFile } = await boot();

    // 没有插件就没有那个目录，也没有那份状态表
    await expect(stat(pluginsDir)).rejects.toThrow();
    await expect(stat(pluginsFile)).rejects.toThrow();
    expect(app.modules.names()).toEqual([]);
    expect(app.routes.list()).toEqual([]);
    // 交出去的那一份：出厂那一行，外加「状态表没坏」—— 所以没有 `stateError` 那一格
    expect(await listing(app)).toEqual({
      plugins: [{ id: "auto-refresh", origin: "factory", enabled: true, state: "installed" }],
    });
  });

  it("放一颗进去：`pipeline` 拦一条、`routes.register` 多一条过程，两样都过线生效", async () => {
    const first = await boot();
    await putPlugin(first.pluginsDir, "smoke", { entry: "index.mjs" }, SMOKE);
    await first.app.stop();

    // 重启：装 / 不装只发生在启动那一趟
    const { app, root } = await boot({ root: first.root });

    // ① 中间件拦得住：这一档挂上了，链底那一下被它短路
    expect(await app.pipelines.hooks().onUnknownTool?.({} as never)).toBe("这一档被用户插件拦下了");
    // ② 过程进了表，模块也挂上了
    expect(app.modules.names()).toEqual(["smoke"]);
    expect(app.routes.list().flatMap((table) => Object.keys(table))).toEqual(["smoke.ping"]);
    // ③ 它登记的那一格设置出现在表里（`settings.get` 交回的就是这一份）
    const note = app.settings.rows().find((row) => row.key === "smokeNote");
    expect(note?.value).toBe("a");

    // ④ 真的过一条 ws 调它：握手报得出这个名字，调用答得回那一条
    const listening = await listen({
      app,
      host: "127.0.0.1",
      port: 0,
      procedures: coreProcedures,
      handlers: coreHandlers(app),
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
    expect(hello.modules).toEqual(["smoke"]);
    expect(hello.procedures).toContain("smoke.ping");

    const api = hostApiOf(transport, app.routes.list()) as unknown as Record<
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
    // 用户写过这一格：停用之后它要还在盘上
    await live.app.settings.write("smokeNote", "b");
    const handlers = pluginsHandlers(live.app);

    // 停用：写的只是**愿望**，这一趟还是装着（重启之后才卸）
    const { plugins } = await handlers["plugins.setEnabled"](
      { id: "smoke", enabled: false },
      { app: live.app },
    );
    expect(plugins).toEqual([
      { id: "auto-refresh", origin: "factory", enabled: true, state: "installed" },
      { id: "smoke", origin: "user", enabled: false, state: "installed" },
    ]);
    expect(JSON.parse(await readFile(live.pluginsFile, "utf-8"))).toEqual({ disabled: ["smoke"] });
    await live.app.stop();

    // 重启之后：那一颗没 `install`，它登记的那四样一样都不在
    const off = await boot({ root: first.root });
    expect(off.app.modules.names()).toEqual([]);
    expect(off.app.routes.list()).toEqual([]);
    expect(off.app.pipelines.of("unknownTool")).toEqual([]);
    expect(off.app.settings.rows().some((row) => row.key === "smokeNote")).toBe(false);
    expect(() => off.app.settings.read("smokeNote")).toThrow(/没有主人/);
    // 宿主照常起来：出厂那一颗与它的设置格都在
    expect(off.app.settings.rows().some((row) => row.key === "autoRefreshTools")).toBe(true);
    // 停用不是删除：它在 `settings.json` 里写的值还在，只是按未知键被点名一次
    expect(await readFile(off.settingsFile, "utf-8")).toBe('{\n  "smokeNote": "b"\n}\n');
    expect(
      off.warnings.filter((line) => line.includes("smokeNote") && line.includes("unknown field")),
    ).toHaveLength(1);
    // `plugins.list` 说得出「已停用」与「愿望关着」
    const listed = await pluginsHandlers(off.app)["plugins.list"](undefined, { app: off.app });
    expect(listed.plugins.find((row) => row.id === "smoke")).toEqual({
      id: "smoke",
      origin: "user",
      enabled: false,
      state: "disabled",
    });
    await off.app.stop();

    // 再启用回来，重启：照旧，连它那一格的值都还在
    const back = await boot({ root: first.root });
    await pluginsHandlers(back.app)["plugins.setEnabled"](
      { id: "smoke", enabled: true },
      { app: back.app },
    );
    expect(JSON.parse(await readFile(back.pluginsFile, "utf-8"))).toEqual({ disabled: [] });
    await back.app.stop();

    const again = await boot({ root: first.root });
    expect(again.app.modules.names()).toEqual(["smoke"]);
    expect(again.app.routes.list().flatMap((table) => Object.keys(table))).toEqual(["smoke.ping"]);
    expect(await again.app.pipelines.hooks().onUnknownTool?.({} as never)).toBe(
      "这一档被用户插件拦下了",
    );
    expect(again.app.settings.read<string>("smokeNote")).toBe("b");
  }, 30_000);

  it("三种坏法 + 撞名：各自只让自己不装、其余插件与出厂照跑、宿主起来、日志与 `plugins.list` 点名", async () => {
    const first = await boot();
    const dir = first.pluginsDir;

    // ① 入口语法错（入口文件在，`import()` 就炸）
    await putPlugin(dir, "bad-entry", { entry: "index.mjs" }, "export default function install( {");
    // ② `install` 抛，且抛之前七个口各登了一样：要验的是「撤干净了」，不是「它失败了」
    await putPlugin(
      dir,
      "bad-install",
      { entry: "index.mjs" },
      `
const identity = (value) => value;
const source = { id: "halfwaySource", discover: async () => {}, candidates: () => [], instantiate: () => [] };

export default function install(app) {
  app.provide("halfway", () => ({ ok: true }));
  app.routes.register({ "halfway.ping": { kind: "query", input: identity, output: identity } }, { "halfway.ping": () => ({}) });
  app.pipeline("unknownTool").use(async () => "这一档不该留下");
  app.on("agent.failed", () => {
    globalThis.__halfwayHeard = true;
  });
  app.rows.claim("session", { key: "halfway", fold: () => ({}) });
  app.settings.register({ key: "halfwayKey", type: "boolean", default: false, label: "不该留下的那一格" });
  app.sources.register(source);
  throw new Error("装到一半抛了");
}
`,
    );
    // ③ 缺 `requires` 与成环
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
    // 撞名：过程名撞核心表（`session.history`）—— 在登记那一刻就拒，不是等 `listen` 的 `mergeProcedures`
    await putPlugin(
      dir,
      "bad-route",
      { entry: "index.mjs" },
      `
const identity = (value) => value;

export default function install(app) {
  app.provide("badRoute", () => ({}));
  app.routes.register(
    { "session.history": { kind: "query", input: identity, output: identity } },
    { "session.history": () => ({}) },
  );
}
`,
    );
    // 与出厂同 id：用户目录里那一颗不顶替出厂
    await putPlugin(
      dir,
      "auto-refresh",
      { entry: "index.mjs" },
      "export default function install() {}",
    );
    // 一棵好的：其余照跑的读数
    await putPlugin(
      dir,
      "good",
      { entry: "index.mjs" },
      'export default function install(app) { app.provide("good", () => ({ ok: true })); }',
    );
    await first.app.stop();

    const { app, warnings } = await boot({ root: first.root });

    // 宿主起来了，出厂与好那一颗照跑
    expect(app.modules.names()).toEqual(["good"]);
    expect(app.routes.list()).toEqual([]);
    expect(app.settings.rows().some((row) => row.key === "autoRefreshTools")).toBe(true);

    // ② 那一颗登过的东西一样都没留下（七个口各验一次）
    expect(app.has("halfway")).toBe(false);
    expect(app.routes.list()).toEqual([]);
    expect(app.pipelines.of("unknownTool")).toEqual([]);
    expect(app.rows.claims("session")).toEqual([]);
    expect(app.settings.rows().some((row) => row.key === "halfwayKey")).toBe(false);
    expect(app.sources.list().some((source) => source.id === "halfwaySource")).toBe(false);
    globalThis.__halfwayHeard = false;
    app.events.emit({ name: "agent.failed" });
    expect(globalThis.__halfwayHeard).toBe(false);

    // 每一颗坏的各有一行 `failed` + 一句点到它的 `reason`（这台宿主说的是中文）
    const rows = (await listing(app)).plugins;
    const failed = (id: string) => rows.find((row) => row.id === id && row.origin === "user");
    expect(failed("good")).toEqual({
      id: "good",
      origin: "user",
      enabled: true,
      state: "installed",
    });
    expect(failed("bad-entry")?.reason).toContain("加载不了");
    expect(failed("bad-entry")?.reason).toContain(join(first.pluginsDir, "bad-entry"));
    expect(failed("bad-install")?.reason).toBe("插件「bad-install」没有装：装到一半抛了");
    expect(failed("needs-ghost")?.reason).toContain("它要的「ghost」没有装上");
    expect(failed("ring-a")?.reason).toContain("它要的「ring-b」没有装上");
    expect(failed("ring-b")?.reason).toContain("它要的「ring-a」没有装上");
    expect(failed("bad-route")?.reason).toBe(
      "插件「bad-route」没有装：过程重名：session.history（核心表上已经有这一条，插件登记的表不许顶掉它）",
    );
    expect(failed("auto-refresh")?.reason).toContain("这一个 id 已经是出厂插件");
    expect(failed("bad-route")?.state).toBe("failed");

    // 日志也点名（没有界面的人只有 stderr 这一行）
    for (const id of ["bad-entry", "bad-install", "needs-ghost", "ring-a", "ring-b", "bad-route"]) {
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
    const handlers = pluginsHandlers(app);

    await expect(
      handlers["plugins.setEnabled"]({ id: "no-such", enabled: false }, { app }),
    ).rejects.toMatchObject({ category: "not-found", code: "plugin-missing" });
    await expect(
      handlers["plugins.setEnabled"]({ id: "auto-refresh", enabled: false }, { app }),
    ).rejects.toMatchObject({ category: "invalid-params", code: "plugin-not-toggleable" });
    // 状态表还没写过：到这一步一次写盘都没有
    await expect(readFile(pluginsFile, "utf-8")).rejects.toThrow();
    await app.stop();

    // 状态表坏了：fail-closed（用户插件一颗都不装），那一句只在顶层 `stateError`（行上不重复），
    // 写口拒写，文件一个字节不改
    await writeFile(pluginsFile, "{ not json");
    const broken = await boot({ root: first.root });
    expect(broken.app.modules.names()).toEqual([]);
    const brokenListing = await listing(broken.app);
    expect(brokenListing.plugins.find((row) => row.id === "smoke")).toEqual({
      id: "smoke",
      origin: "user",
      enabled: false,
      state: "failed",
    });
    expect(brokenListing.stateError).toContain(`「${pluginsFile}」不是一份 JSON`);
    // 日志也点名（那一行一律英文）
    expect(broken.errors.some((line) => line.includes(`No user plugin was installed`))).toBe(true);
    expect(broken.errors.some((line) => line.includes(`"${pluginsFile}" is not JSON`))).toBe(true);
    await expect(
      pluginsHandlers(broken.app)["plugins.setEnabled"](
        { id: "smoke", enabled: true },
        { app: broken.app },
      ),
    ).rejects.toMatchObject({ category: "invalid-params", code: "config-unreadable" });
    expect(await readFile(pluginsFile, "utf-8")).toBe("{ not json");
  }, 30_000);

  it("`plugins.list` 的 `reason` 跟着宿主的语言走（zh / en 各起一次），日志那一行两趟都是英文", async () => {
    const first = await boot();
    // 一颗坏插件：目录在、里面没有 plugin.json
    await mkdir(join(first.pluginsDir, "no-manifest"), { recursive: true });
    await first.app.stop();

    const zh = await boot({ root: first.root, language: "zh" });
    expect((await listing(zh.app)).plugins.find((row) => row.id === "no-manifest")?.reason).toBe(
      "插件「no-manifest」没有装：这个目录里没有 plugin.json",
    );
    expect(zh.warnings).toContain(
      'Plugin "no-manifest" was not installed: this directory has no plugin.json',
    );
    await zh.app.stop();

    const en = await boot({ root: first.root, language: "en" });
    expect((await listing(en.app)).plugins.find((row) => row.id === "no-manifest")?.reason).toBe(
      'Plugin "no-manifest" was not installed: this directory has no plugin.json',
    );
    // 日志那一行不跟设置走：两趟都是英文那一句（`TRD.md` 附录 A.3）
    expect(en.warnings).toContain(
      'Plugin "no-manifest" was not installed: this directory has no plugin.json',
    );
  }, 30_000);

  it("目录里一颗用户插件都没有时，坏掉的 `plugins.json` 仍然被说出来（顶层 `stateError`）", async () => {
    const first = await boot();
    // `{}` 也算写坏：宿主自己写出来的一定带 `disabled`
    await writeFile(first.pluginsFile, `${JSON.stringify({})}\n`);
    await first.app.stop();

    const { app, pluginsDir, pluginsFile, errors } = await boot({ root: first.root });

    // 没有用户插件：插件目录一个子目录都没有（连那个目录也不在），所以没有哪一行挂得住那一句
    await expect(stat(pluginsDir)).rejects.toThrow();
    const one = await listing(app);
    expect(one.plugins.filter((row) => row.origin === "user")).toEqual([]);
    expect(one.stateError).toBe(`「${pluginsFile}」的形状不对：要的是 { "disabled": ["id", …] }`);
    // 日志也点名（英文那一句）
    expect(errors).toContain(
      `No user plugin was installed: "${pluginsFile}" is the wrong shape: expected { "disabled": ["id", …] }`,
    );
  }, 30_000);

  it("不认识的 id 留在状态表里：开关别的插件时原样带回去（不删、不改写）", async () => {
    const first = await boot();
    await putPlugin(first.pluginsDir, "smoke", { entry: "index.mjs" }, SMOKE);
    await writeFile(first.pluginsFile, `${JSON.stringify({ disabled: ["gone"] }, null, 2)}\n`);
    await first.app.stop();

    const { app, pluginsFile } = await boot({ root: first.root });
    // 目录没了的那个 id 不列在表里（它不挂东西），但也没被抹掉
    expect((await listing(app)).plugins.map((row) => row.id)).toEqual(["auto-refresh", "smoke"]);
    await pluginsHandlers(app)["plugins.setEnabled"]({ id: "smoke", enabled: false }, { app });
    expect(JSON.parse(await readFile(pluginsFile, "utf-8"))).toEqual({
      disabled: ["gone", "smoke"],
    });
  }, 30_000);
});
