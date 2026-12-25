import { afterEach, describe, expect, it } from "vitest";

import type { App } from "../../app/App.js";
import { testbed, type McpTestbed } from "../../../test/bed.js";
import { hostRoutesOf } from "../trpc/router.js";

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

describe("SearchPlugin：服务与 search.* 两条路由都归它", () => {
  it("预装默认就在：`app.search` 在、两条路由在；卸载之后两样一起不在", async () => {
    const bed = await testbed("agents-search-plugin-");
    opened.push(bed);

    expect(bed.app.search).toBeDefined();
    expect(routeNamesOf(bed.app)).toContain("search.messages");
    expect(routeNamesOf(bed.app)).toContain("search.sessions");
    expect(bed.app.sources.list().map((source) => source.id)).toContain("session-search");

    await bed.app.unuse("search");

    expect(bed.app.hasService("search")).toBe(false);
    expect(routeNamesOf(bed.app)).not.toContain("search.messages");
    expect(routeNamesOf(bed.app)).not.toContain("search.sessions");
    expect(bed.app.sources.list().map((source) => source.id)).not.toContain("session-search");
  }, 30_000);

  it('`without: ["search"]`：路由表里没有那两条，hasService 说不在、app.search 是 undefined', async () => {
    const bed = await testbed("agents-search-plugin-", { without: ["search"] });
    opened.push(bed);

    expect(routeNamesOf(bed.app)).not.toContain("search.messages");
    expect(routeNamesOf(bed.app)).not.toContain("search.sessions");
    expect(bed.app.installed()).not.toContain("search");
    expect(bed.app.hasService("search")).toBe(false);
    expect(bed.app.search).toBeUndefined();
  }, 30_000);
});
