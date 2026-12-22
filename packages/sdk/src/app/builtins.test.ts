import { rm } from "node:fs/promises";

import { afterEach, describe, expect, it } from "vitest";

import { App, builtinPlugins, serviceOf } from "./App.js";
import { HostError } from "./errors.js";
import { hostRoutesOf, routeNames } from "../plugins/trpc/router.js";
import { pathsUnder, tempDir, testSeed } from "../../test/bed.js";

const opened: { readonly app: App; readonly root: string }[] = [];

afterEach(async () => {
  for (const one of opened.splice(0)) {
    try {
      await one.app.stop();
    } finally {
      await rm(one.root, { recursive: true, force: true });
    }
  }
});

/** 预装插件：十二域加存储两颗。 */
const PREINSTALLED_IDS = [
  "sqlite-store",
  "file-blobs",
  "settings",
  "config",
  "definitions",
  "search",
  "credentials",
  "asset",
  "form",
  "models",
  "notice",
  "session",
  "workspace",
];

async function defaultApp(without?: readonly string[]): Promise<App> {
  const root = await tempDir("agents-builtins-");
  const app = new App({
    paths: pathsUnder(root),
    seed: testSeed(),
    log: { info: () => undefined, warn: () => undefined, error: () => undefined },
    ...(without === undefined ? {} : { without }),
  });
  opened.push({ app, root });
  return app;
}

function failureOf(run: () => unknown): HostError {
  try {
    run();
  } catch (cause) {
    if (cause instanceof HostError) return cause;
    throw cause;
  }
  throw new Error("这一次调用本该失败");
}

describe("预装插件：`new App({ paths })` 就带齐十二域与存储", () => {
  it("默认 start() 之后服务全在、installed() 列出预装 id、路由表齐", async () => {
    const app = await defaultApp();
    await app.start();

    expect(app.installed()).toEqual(PREINSTALLED_IDS);
    expect(app.serviceNames).toEqual([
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
    ]);

    expect(app.assets).toBeDefined();
    expect(app.forms).toBeDefined();
    expect(app.models).toBeDefined();
    expect(app.notices).toBeDefined();
    expect(app.sessions).toBeDefined();
    expect(app.workspaces).toBeDefined();
    expect(app.settings).toBeDefined();
    expect(app.config).toBeDefined();
    expect(app.definitions).toBeDefined();
    expect(app.store).toBeDefined();
    expect(app.blobs).toBeDefined();

    const names = routeNames(hostRoutesOf(app));
    for (const name of [
      "session.history",
      "workspace.list",
      "settings.get",
      "models.endpoints.list",
      "asset.list",
      "form.list",
      "notice.list",
      "search.messages",
      "runtime.agent.runOnce",
      "host.initialize",
    ]) {
      expect(names).toContain(name);
    }
  }, 30_000);

  it('`without: ["search"]`：serviceOf 报 search-missing，search.* 路由不在 hostRoutesOf 里', async () => {
    const app = await defaultApp(["search"]);
    await app.start();

    expect(app.installed()).not.toContain("search");
    expect(app.serviceNames).not.toContain("search");
    expect(routeNames(hostRoutesOf(app))).not.toContain("search.messages");
    expect(routeNames(hostRoutesOf(app))).toContain("session.history");

    const failure = failureOf(() => serviceOf(app, "search"));
    expect(failure.code).toBe("search-missing");
    expect(failure.category).toBe("unsupported");
  }, 30_000);

  it("builtinPlugins() 每次交回新的实例：id 一样，对象不共用", () => {
    const first = builtinPlugins();
    const second = builtinPlugins();

    expect(first.map((plugin) => plugin.id)).toEqual(PREINSTALLED_IDS);
    expect(second.map((plugin) => plugin.id)).toEqual(PREINSTALLED_IDS);
    expect(first[0]).not.toBe(second[0]);
  });
});
