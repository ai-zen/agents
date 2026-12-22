import { afterEach, describe, expect, it } from "vitest";

import { serviceOf, type App } from "../../app/App.js";
import { HostError } from "../../app/errors.js";
import { testbed, type McpTestbed } from "../../../test/bed.js";
import { hostRoutesOf } from "../trpc/router.js";
import { SearchPlugin } from "./index.js";

const opened: McpTestbed[] = [];

afterEach(async () => {
  for (const bed of opened.splice(0)) {
    await bed.app.stop();
    await bed.dispose();
  }
});

function routeNamesOf(app: Pick<App, "routes">): string[] {
  return hostRoutesOf(app).flatMap((table) => Object.keys(table));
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

describe("SearchPlugin：服务与 search.* 两条路由都归它", () => {
  it("装上：`app.search` 在、两条路由在；卸载之后两样一起不在", async () => {
    const bed = await testbed("agents-search-plugin-", { start: false });
    opened.push(bed);
    bed.app.use(new SearchPlugin());
    await bed.app.start();

    expect(bed.app.search).toBeDefined();
    expect(routeNamesOf(bed.app)).toContain("search.messages");
    expect(routeNamesOf(bed.app)).toContain("search.sessions");

    await bed.app.unuse("search");

    expect(bed.app.search).toBeUndefined();
    expect(routeNamesOf(bed.app)).not.toContain("search.messages");
    expect(routeNamesOf(bed.app)).not.toContain("search.sessions");
  }, 30_000);

  it("不装：路由表里没有那两条，serviceOf 报 unsupported / search-missing", async () => {
    const bed = await testbed("agents-search-plugin-");
    opened.push(bed);

    expect(routeNamesOf(bed.app)).not.toContain("search.messages");
    expect(routeNamesOf(bed.app)).not.toContain("search.sessions");

    const failure = failureOf(() => serviceOf(bed.app, "search"));
    expect(failure.code).toBe("search-missing");
    expect(failure.category).toBe("unsupported");
    expect(failure.message).toContain("app.search");
  }, 30_000);
});
