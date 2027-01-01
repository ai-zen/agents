import { mkdir } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { assemble } from "../workspace/Assembly.js";
import type { Permissions } from "../agents/Permissions.js";
import { testbed, toolContext, type McpTestbed } from "../../../test/bed.js";
import type { App } from "../../app/App.js";
import { FIND_SESSION_CONTENT_TOOL, READ_SESSION_CONTENT_TOOL } from "./names.js";
import { createSessionSearchTools } from "./sessionSearchTools.js";

const KEYWORD = "代号蓝鲸方案";

const opened: McpTestbed[] = [];

afterEach(async () => {
  for (const bed of opened.splice(0)) await bed.dispose();
});

async function bench(): Promise<{
  readonly app: App;
  readonly cwd: string;
  readonly caller: string;
  readonly sibling: string;
  readonly archive1: string;
  readonly archive2: string;
  readonly archivedA: string;
  readonly otherWorkspace: string;
}> {
  const bed = await testbed("agents-session-search-");
  opened.push(bed);
  const app = bed.app;
  const cwd = bed.cwd;
  const otherCwd = join(bed.root, "other");
  await mkdir(otherCwd, { recursive: true });

  const wsA = await app.workspaces.ensure(cwd);
  const wsB = await app.workspaces.ensure(otherCwd);
  const create = async (workspace_id: string) =>
    (await app.sessions.create({ workspace_id, agent_id: "default", model_id: "test-model" })).id;

  const archive1 = await create(wsA.id);
  const archive2 = await create(wsA.id);
  const caller = await create(wsA.id);
  const sibling = await create(wsA.id);
  const archivedA = await create(wsA.id);
  const otherWorkspace = await create(wsB.id);

  await app.sessions.patch(archive1, { archived_at: 111 });
  await app.sessions.patch(archive2, { archived_at: 222, handoff_from: archive1 });
  await app.sessions.patch(caller, { handoff_from: archive2 });
  await app.sessions.patch(archivedA, { archived_at: 333 });
  await app.sessions.patch(sibling, { archived_at: 444 });

  const add = async (
    session_id: string,
    id: string,
    content: string,
    extra: Record<string, unknown> = {},
  ) =>
    await app.store.sessionMessages.upsert(session_id, {
      id,
      created_at: 1_000,
      role: "user",
      content,
      ...extra,
    } as never);

  await add(caller, "c-visible", `${KEYWORD}：本会话里的一句`);
  await add(caller, "c-hidden", `${KEYWORD}：隐藏的那一句`, { hidden: true });
  await add(archive1, "a1-1", `${KEYWORD}：第一代存档开头`);
  await add(archive2, "a2-tool", `${KEYWORD}：第二代工具输出`, { role: "tool" });
  await add(archive2, "a2-1", `${KEYWORD}：窗口前一条`);
  await add(archive2, "a2-2", `${KEYWORD}：窗口目标`);
  await add(archive2, "a2-3", `${KEYWORD}：窗口后一条`);
  await add(sibling, "sib-1", `${KEYWORD}：同项目兄弟会话`);
  await add(otherWorkspace, "other-1", `${KEYWORD}：另一个项目`);

  return { app, cwd, caller, sibling, archive1, archive2, archivedA, otherWorkspace };
}

function toolOf(app: App, name: string) {
  const tool = createSessionSearchTools(app).find((one) => one.name === name);
  if (tool === undefined) throw new Error(`工具 ${name} 没造出来`);
  return tool;
}

function findings(result: unknown): {
  hits: {
    session_id: string;
    message_id: string;
    archived: boolean;
    snippet: string;
    role: string;
  }[];
  truncated?: boolean;
} {
  return JSON.parse(String(result)) as never;
}

describe("find_session_content：按范围搜消息正文", () => {
  it("默认 workspace：本工作区的可见消息都能搜到（含归档），隐藏消息与别的项目搜不到", async () => {
    const { app, cwd, caller, archive1, archive2, sibling, otherWorkspace } = await bench();
    const tool = toolOf(app, FIND_SESSION_CONTENT_TOOL);

    const outcome = findings(
      await tool.call({ query: KEYWORD }, toolContext({ cwd, session_id: caller })),
    );
    const ids = outcome.hits.map((hit) => hit.message_id);
    expect(ids).toContain("c-visible");
    expect(ids).toContain("a1-1");
    expect(ids).toContain("a2-tool");
    expect(ids).toContain("sib-1");
    expect(ids).not.toContain("c-hidden");
    expect(ids).not.toContain("other-1");

    const byId = new Map(outcome.hits.map((hit) => [hit.message_id, hit]));
    expect(byId.get("a1-1")).toMatchObject({ session_id: archive1, archived: true });
    expect(byId.get("a2-tool")).toMatchObject({
      session_id: archive2,
      archived: true,
      role: "tool",
    });
    expect(byId.get("c-visible")).toMatchObject({ session_id: caller, archived: false });
    expect(byId.get("sib-1")?.session_id).toBe(sibling);
    expect(outcome.hits.some((hit) => hit.session_id === otherWorkspace)).toBe(false);
    expect(byId.get("a1-1")?.snippet).toContain(KEYWORD);
  });

  it("scope=lineage：只有当前会话与 handoff_from 链上的存档，同项目的兄弟会话不在内", async () => {
    const { app, cwd, caller, archive1, archive2 } = await bench();
    const tool = toolOf(app, FIND_SESSION_CONTENT_TOOL);

    const outcome = findings(
      await tool.call(
        { query: KEYWORD, scope: "lineage" },
        toolContext({ cwd, session_id: caller }),
      ),
    );
    const ids = outcome.hits.map((hit) => hit.message_id);
    expect(ids).toContain("c-visible");
    expect(ids).toContain("a1-1");
    expect(ids).toContain("a2-tool");
    expect(ids).not.toContain("sib-1");
    expect(ids).not.toContain("c-hidden");
    expect(new Set(outcome.hits.map((hit) => hit.session_id))).toEqual(
      new Set([caller, archive1, archive2]),
    );
  });

  it("给了 sessionId：必须落在解析出的范围内；越界、查无此会话都明确拒绝", async () => {
    const { app, cwd, caller, archive1, sibling, otherWorkspace } = await bench();
    const tool = toolOf(app, FIND_SESSION_CONTENT_TOOL);

    const narrowed = findings(
      await tool.call(
        { query: KEYWORD, session_id: archive1 },
        toolContext({ cwd, session_id: caller }),
      ),
    );
    expect(narrowed.hits.map((hit) => hit.message_id)).toEqual(["a1-1"]);

    const siblingInLineage = JSON.parse(
      String(
        await tool.call(
          { query: KEYWORD, session_id: sibling, scope: "lineage" },
          toolContext({ cwd, session_id: caller }),
        ),
      ),
    ) as { rejected?: string };
    expect(siblingInLineage.rejected).toBe("out-of-scope");

    const otherInWorkspace = JSON.parse(
      String(
        await tool.call(
          { query: KEYWORD, session_id: otherWorkspace },
          toolContext({ cwd, session_id: caller }),
        ),
      ),
    ) as { rejected?: string };
    expect(otherInWorkspace.rejected).toBe("out-of-scope");

    const missing = JSON.parse(
      String(
        await tool.call(
          { query: KEYWORD, session_id: "s-nope" },
          toolContext({ cwd, session_id: caller }),
        ),
      ),
    ) as { rejected?: string };
    expect(missing.rejected).toBe("session-missing");
  });

  it("limit 与截断：多出一条就置 truncated；超上限、非法值、空关键词都回说明", async () => {
    const { app, cwd, caller } = await bench();
    const tool = toolOf(app, FIND_SESSION_CONTENT_TOOL);

    const one = findings(
      await tool.call({ query: KEYWORD, limit: 1 }, toolContext({ cwd, session_id: caller })),
    );
    expect(one.hits).toHaveLength(1);
    expect(one.truncated).toBe(true);

    const tooMany = await tool.call(
      { query: KEYWORD, limit: 21 },
      toolContext({ cwd, session_id: caller }),
    );
    expect(String(tooMany)).toContain("at most 20");

    const badScope = await tool.call(
      { query: KEYWORD, scope: "all" },
      toolContext({ cwd, session_id: caller }),
    );
    expect(String(badScope)).toContain('"workspace" or "lineage"');

    const empty = await tool.call({ query: "   " }, toolContext({ cwd, session_id: caller }));
    expect(String(empty)).toContain("non-empty string");
  });

  it("调用它的 agent 不属于任何会话：抛错，说清原因", async () => {
    const { app, cwd } = await bench();
    const tool = toolOf(app, FIND_SESSION_CONTENT_TOOL);
    await expect(tool.call({ query: KEYWORD }, toolContext({ cwd }))).rejects.toThrow(
      /does not belong to any session/,
    );
  });
});

describe("read_session_content：按 sessionId + messageId 读原文与上下文", () => {
  it("隐藏消息查不到但读得回；输出带窗口 before/after", async () => {
    const { app, cwd, caller, archive2 } = await bench();
    const tool = toolOf(app, READ_SESSION_CONTENT_TOOL);

    const hidden = JSON.parse(
      String(
        await tool.call(
          { session_id: caller, message_id: "c-hidden" },
          toolContext({ cwd, session_id: caller }),
        ),
      ),
    ) as {
      message: { id: string; content: string; role: string };
      before: unknown[];
      after: unknown[];
    };
    expect(hidden.message.id).toBe("c-hidden");
    expect(hidden.message.content).toContain("隐藏的那一句");

    const windowed = JSON.parse(
      String(
        await tool.call(
          { session_id: archive2, message_id: "a2-2", before: 1, after: 1 },
          toolContext({ cwd, session_id: caller }),
        ),
      ),
    ) as {
      session_id: string;
      message: { id: string; content: string };
      before: { id: string }[];
      after: { id: string }[];
    };
    expect(windowed.session_id).toBe(archive2);
    expect(windowed.message.id).toBe("a2-2");
    expect(windowed.before.map((one) => one.id)).toContain("a2-1");
    expect(windowed.after.map((one) => one.id)).toContain("a2-3");
  });

  it("默认窗口前后各 2 条；跨工作区/链外会话拒绝；消息不在该会话里拒绝", async () => {
    const { app, cwd, caller, archive1, otherWorkspace } = await bench();
    const tool = toolOf(app, READ_SESSION_CONTENT_TOOL);
    for (let i = 0; i < 5; i += 1) {
      await app.store.sessionMessages.upsert(archive1, {
        id: `b-${i}`,
        created_at: 3_000 + i,
        role: "user",
        content: `第 ${i} 条`,
      } as never);
    }

    const short = JSON.parse(
      String(
        await tool.call(
          { session_id: archive1, message_id: "b-2" },
          toolContext({ cwd, session_id: caller }),
        ),
      ),
    ) as { before: { id: string }[]; after: { id: string }[] };
    expect(short.before.map((one) => one.id)).toEqual(["b-0", "b-1"]);
    expect(short.after.map((one) => one.id)).toEqual(["b-3", "b-4"]);

    const outOfScope = JSON.parse(
      String(
        await tool.call(
          { session_id: otherWorkspace, message_id: "other-1" },
          toolContext({ cwd, session_id: caller }),
        ),
      ),
    ) as { rejected?: string };
    expect(outOfScope.rejected).toBe("out-of-scope");

    const wrongSession = JSON.parse(
      String(
        await tool.call(
          { session_id: caller, message_id: "a1-1" },
          toolContext({ cwd, session_id: caller }),
        ),
      ),
    ) as { rejected?: string };
    expect(wrongSession.rejected).toBe("message-missing");
  });

  it("超大的那一条：整体超上限时按仓内习惯落盘并给出 head/tail 预览", async () => {
    const { app, cwd, caller } = await bench();
    const tool = toolOf(app, READ_SESSION_CONTENT_TOOL);
    await app.store.sessionMessages.upsert(caller, {
      id: "c-big",
      created_at: 2_000,
      role: "tool",
      content: "x".repeat(40_000),
    } as never);

    const outcome = JSON.parse(
      String(
        await tool.call(
          { session_id: caller, message_id: "c-big" },
          toolContext({ cwd, session_id: caller }),
        ),
      ),
    ) as {
      outputTooLarge?: boolean;
      chars?: number;
      files?: Record<string, string>;
      head?: string;
    };
    expect(outcome.outputTooLarge).toBe(true);
    expect(outcome.chars).toBeGreaterThan(40_000);
    expect(Object.keys(outcome.files ?? {})).toContain("result.txt");
    expect(outcome.head).toContain("x");
  });
});

describe("装配：两个工具随 search 来源提供，受权限与形态过滤", () => {
  const allowed: Permissions = {
    tools: { allow: [FIND_SESSION_CONTENT_TOOL, READ_SESSION_CONTENT_TOOL] },
    skills: { allow: [] },
    mcps: { allow: [] },
  };
  const denied: Permissions = {
    tools: { deny: [FIND_SESSION_CONTENT_TOOL, READ_SESSION_CONTENT_TOOL] },
    skills: { allow: [] },
    mcps: { allow: [] },
  };

  it("允许清单里有就在；deny 或 not-allowed 就不在；一次性调用排除", async () => {
    const { app, cwd } = await bench();
    const model = { input: ["text"] as ("text" | "image" | "file")[], tools: true };

    const human = assemble(app, {
      cwd,
      model,
      permissions: allowed,
      shape: "human",
    });
    expect(human.tools.map((one) => one.name)).toEqual(
      expect.arrayContaining([FIND_SESSION_CONTENT_TOOL, READ_SESSION_CONTENT_TOOL]),
    );

    const deniedNames = assemble(app, {
      cwd,
      model,
      permissions: denied,
      shape: "human",
    }).tools.map((one) => one.name);
    expect(deniedNames).not.toContain(FIND_SESSION_CONTENT_TOOL);
    expect(deniedNames).not.toContain(READ_SESSION_CONTENT_TOOL);

    const oneShot = assemble(app, { cwd, model, permissions: allowed, shape: "one-shot" });
    expect(oneShot.tools.map((one) => one.name)).not.toContain(FIND_SESSION_CONTENT_TOOL);
    expect(oneShot.tools.map((one) => one.name)).not.toContain(READ_SESSION_CONTENT_TOOL);
    expect(
      oneShot.report.some(
        (one) =>
          one.why === "excluded" &&
          (one.name === FIND_SESSION_CONTENT_TOOL || one.name === READ_SESSION_CONTENT_TOOL),
      ),
    ).toBe(true);
  });
});
