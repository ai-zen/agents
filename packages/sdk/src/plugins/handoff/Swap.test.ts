import { describe, expect, it, afterEach } from "vitest";

import { testbed, type McpTestbed } from "../../../test/bed.js";
import { sessionRowSchema } from "../session/records.js";
import { commitSwap, createResumeInstruction, earlierArchivesOf } from "./Swap.js";

const opened: McpTestbed[] = [];

afterEach(async () => {
  for (const bed of opened.splice(0)) await bed.dispose();
});

async function awake(): Promise<{
  readonly app: McpTestbed["app"];
  readonly session_id: string;
  readonly live: Awaited<ReturnType<McpTestbed["app"]["sessions"]["wake"]>>;
}> {
  const bed = await testbed("agents-swap-fields-");
  opened.push(bed);
  const app = bed.app;
  const workspace = await app.workspaces.ensure(bed.cwd);
  const row = await app.sessions.create({
    workspace_id: workspace.id,
    agent_id: "default",
    model_id: "test-model",
  });
  const live = await app.sessions.wake(row.id);
  return { app, session_id: row.id, live };
}

describe("交接换手写下的存档指针（handoff_from / archived_at）", () => {
  it("换手一次：存档行带 archived_at 与旧行的 handoff_from，当前行 handoff_from 指向存档，lineage 不动", async () => {
    const { app, session_id, live } = await awake();

    const outcome = await commitSwap(app, {
      session: live,
      handoffPath: "/tmp/handoff.md",
      swapped_at: 555,
    });

    const active = await app.sessions.row(session_id);
    const archived = await app.sessions.row(outcome.archived_session_id);
    expect(active?.handoff_from).toBe(outcome.archived_session_id);
    expect(active?.archived_at ?? null).toBeNull();
    expect(archived?.archived_at).toBe(555);
    expect(archived?.handoff_from ?? null).toBeNull();
    expect(archived?.lineage).toBeNull();
    expect(archived?.name_source).toBe("handoff");
  });

  it("换手两次：新存档指向上一代存档，当前行指向新存档，沿 handoff_from 能走完整条链", async () => {
    const { app, session_id, live } = await awake();

    const first = await commitSwap(app, {
      session: live,
      handoffPath: "/tmp/one.md",
      swapped_at: 555,
    });
    const second = await commitSwap(app, {
      session: live,
      handoffPath: "/tmp/two.md",
      swapped_at: 777,
    });
    expect(second.archived_session_id).not.toBe(first.archived_session_id);

    const active = await app.sessions.row(session_id);
    const newest = await app.sessions.row(second.archived_session_id);
    const oldest = await app.sessions.row(first.archived_session_id);
    expect(active?.handoff_from).toBe(second.archived_session_id);
    expect(newest?.handoff_from).toBe(first.archived_session_id);
    expect(newest?.archived_at).toBe(777);
    expect(oldest?.handoff_from ?? null).toBeNull();
    expect(oldest?.archived_at).toBe(555);
    expect(await earlierArchivesOf(app, second.archived_session_id)).toEqual([
      first.archived_session_id,
    ]);
    expect(await earlierArchivesOf(app, first.archived_session_id)).toEqual([]);
  });

  it("恢复指令：带上本次接手的存档 id 与更早的存档链，并告知两件检索工具", async () => {
    const withArchive = createResumeInstruction("/tmp/handoff.md", {
      archived_session_id: "s-archive-2",
      earlier: ["s-archive-1"],
    });
    expect(withArchive).toContain("s-archive-2");
    expect(withArchive).toContain("s-archive-1");
    expect(withArchive).toContain("find_session_content");
    expect(withArchive).toContain("read_session_content");
    expect(withArchive).toContain("/tmp/handoff.md");

    const plain = createResumeInstruction("/tmp/handoff.md");
    expect(plain).not.toContain("archived session is");
  });

  it("旧库里的会话行没有这两个字段照样 parse；带着它们也 parse 得出来", () => {
    const old = {
      id: "s-old",
      workspace_id: "ws",
      name: "旧会话",
      name_source: "default",
      pinned: false,
      agent_id: "default",
      model_id: null,
      reasoning_level: null,
      lineage: null,
      created_at: 1,
      updated_at: 2,
      ext: {},
    };
    const parsed = sessionRowSchema.parse(old);
    expect(parsed.handoff_from).toBeUndefined();
    expect(parsed.archived_at).toBeUndefined();

    const withFields = sessionRowSchema.parse({
      ...old,
      handoff_from: "s-archive",
      archived_at: 5,
    });
    expect(withFields.handoff_from).toBe("s-archive");
    expect(withFields.archived_at).toBe(5);
  });
});

describe("换手后的会话标识与存档说明", () => {
  it("当前上下文仍有一条自己的会话 id 消息；存档会话尾部有一条可搜索的存档说明", async () => {
    const { app, session_id, live } = await awake();
    const outcome = await commitSwap(app, { session: live, handoffPath: "/tmp/handoff.md" });
    const archived_id = outcome.archived_session_id;

    const activeRows = await app.store.sessionMessages.listBySession(session_id);
    const identity = activeRows.at(-1);
    expect(identity?.role).toBe("system");
    expect(identity?.hidden).toBe(true);
    expect(identity?.content).toBe(`Your session id is ${session_id}.`);
    expect(identity?.source).toEqual({ kind: "system", label: "session id" });

    const archivedRows = await app.store.sessionMessages.listBySession(archived_id);
    const note = archivedRows.at(-1);
    expect(note?.role).toBe("system");
    expect(note?.hidden).not.toBe(true);
    expect(note?.source).toEqual({ kind: "system", label: "archive" });
    expect(note?.content).toBe(`This session has been archived; its session id is ${archived_id}.`);

    const hits = await app.search.messages(archived_id, {
      within: { session_id: archived_id },
      limit: 10,
    });
    expect(hits.map((hit) => hit.message_id)).toContain(note?.id);
  });

  it("新建的会话只注入自己的会话 id", async () => {
    const { app, session_id } = await awake();
    const rows = await app.store.sessionMessages.listBySession(session_id);
    const identity = rows.find(
      (row) => row.source?.kind === "system" && row.source.label === "session id",
    );
    expect(identity?.content).toBe(`Your session id is ${session_id}.`);
    expect(identity?.hidden).toBe(true);
  });
});
