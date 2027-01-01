import { afterEach, describe, expect, it } from "vitest";

import { testbed } from "../../../test/bed.js";

const beds: Array<Awaited<ReturnType<typeof testbed>>> = [];

afterEach(async () => {
  for (const bed of beds.splice(0)) await bed.dispose();
});

describe("Sessions.patch：同一段会话的并发写不丢更新", () => {
  it("空 patch（touch）与改名同时发出：改名不会被旧行盖回去", async () => {
    const bed = await testbed("agents-session-patch-");
    beds.push(bed);
    const workspace = await bed.app.workspaces.ensure(bed.cwd);
    const row = await bed.app.sessions.create({
      workspace_id: workspace.id,
      agent_id: "default",
      model_id: "test-model",
    });

    const originalGet = bed.store.sessions.get.bind(bed.store.sessions);
    let markFirstRead: () => void = () => {};
    const firstRead = new Promise<void>((resolve) => {
      markFirstRead = resolve;
    });
    let releaseFirstRead: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      releaseFirstRead = resolve;
    });
    let reads = 0;
    bed.store.sessions.get = async (id) => {
      const found = await originalGet(id);
      if (id === row.id && ++reads === 1) {
        markFirstRead();
        await gate;
      }
      return found;
    };

    const touch = bed.app.sessions.patch(row.id, {});
    await firstRead;
    const rename = bed.app.sessions.patch(row.id, { name: "新名字", name_source: "user" });
    await new Promise<void>((resolve) => setImmediate(resolve));
    releaseFirstRead();
    await Promise.all([touch, rename]);

    const after = await bed.app.sessions.row(row.id);
    expect(after?.name).toBe("新名字");
    expect(after?.name_source).toBe("user");
  });
});
