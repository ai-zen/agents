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
  readonly sessionId: string;
  readonly live: Awaited<ReturnType<McpTestbed["app"]["sessions"]["wake"]>>;
}> {
  const bed = await testbed("agents-swap-fields-");
  opened.push(bed);
  const app = bed.app;
  const workspace = app.workspaces.ensure(bed.cwd);
  const row = app.sessions.create({
    workspaceId: workspace.id,
    agentId: "default",
    modelId: "test-model",
  });
  const live = await app.sessions.wake(row.id);
  return { app, sessionId: row.id, live };
}

describe("交接换手写下的存档指针（handoffFrom / archivedAt）", () => {
  it("换手一次：存档行带 archivedAt 与旧行的 handoffFrom，当前行 handoffFrom 指向存档，lineage 不动", async () => {
    const { app, sessionId, live } = await awake();

    const outcome = commitSwap(app, {
      session: live,
      handoffPath: "/tmp/handoff.md",
      swappedAt: 555,
    });

    const active = app.sessions.row(sessionId);
    const archived = app.sessions.row(outcome.archivedSessionId);
    expect(active?.handoffFrom).toBe(outcome.archivedSessionId);
    expect(active?.archivedAt ?? null).toBeNull();
    expect(archived?.archivedAt).toBe(555);
    expect(archived?.handoffFrom ?? null).toBeNull();
    expect(archived?.lineage).toBeNull();
    expect(archived?.nameSource).toBe("handoff");
  });

  it("换手两次：新存档指向上一代存档，当前行指向新存档，沿 handoffFrom 能走完整条链", async () => {
    const { app, sessionId, live } = await awake();

    const first = commitSwap(app, {
      session: live,
      handoffPath: "/tmp/one.md",
      swappedAt: 555,
    });
    const second = commitSwap(app, {
      session: live,
      handoffPath: "/tmp/two.md",
      swappedAt: 777,
    });
    expect(second.archivedSessionId).not.toBe(first.archivedSessionId);

    const active = app.sessions.row(sessionId);
    const newest = app.sessions.row(second.archivedSessionId);
    const oldest = app.sessions.row(first.archivedSessionId);
    expect(active?.handoffFrom).toBe(second.archivedSessionId);
    expect(newest?.handoffFrom).toBe(first.archivedSessionId);
    expect(newest?.archivedAt).toBe(777);
    expect(oldest?.handoffFrom ?? null).toBeNull();
    expect(oldest?.archivedAt).toBe(555);
    expect(earlierArchivesOf(app, second.archivedSessionId)).toEqual([first.archivedSessionId]);
    expect(earlierArchivesOf(app, first.archivedSessionId)).toEqual([]);
  });

  it("恢复指令：带上本次接手的存档 id 与更早的存档链，并告知两件检索工具", async () => {
    const withArchive = createResumeInstruction("/tmp/handoff.md", {
      archivedSessionId: "s-archive-2",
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
      workspaceId: "ws",
      name: "旧会话",
      nameSource: "default",
      pinned: false,
      agentId: "default",
      modelId: null,
      thinkingLevel: null,
      lineage: null,
      createdAt: 1,
      updatedAt: 2,
      ext: {},
    };
    const parsed = sessionRowSchema.parse(old);
    expect(parsed.handoffFrom).toBeUndefined();
    expect(parsed.archivedAt).toBeUndefined();

    const withFields = sessionRowSchema.parse({
      ...old,
      handoffFrom: "s-archive",
      archivedAt: 5,
    });
    expect(withFields.handoffFrom).toBe("s-archive");
    expect(withFields.archivedAt).toBe(5);
  });
});
