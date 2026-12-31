import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { Model } from "@ai-zen/agents-core";
import type { AgentNS, ChatRequest, ModelDeclaration } from "@ai-zen/agents-core";
import { afterEach, describe, expect, it } from "vitest";

import { App } from "../../app/App.js";
import { HostError } from "../../app/errors.js";
import type { EndpointModelOptions } from "../models/EndpointModel.js";
import { MODEL_FAMILIES } from "../models/registry.js";
import { MemoryBlobs } from "../memory-blobs/MemoryBlobs.js";
import { MemoryStore } from "../memory-store/MemoryStore.js";
import { MemoryStorePlugin } from "../memory-store/index.js";
import { MemoryBlobsPlugin } from "../memory-blobs/index.js";
import {
  seedCatalog,
  tempDir,
  testSeed,
  toolContext,
  until,
  writeSettings,
} from "../../../test/bed.js";
import { pathsFor } from "../../app/paths.js";
import { assemble } from "../workspace/Assembly.js";
import { createHostApiRouter } from "../trpc/router.js";
import { scheduleRoutes } from "../trpc/routes/schedule.js";
import { ScheduleSource } from "./ScheduleSource.js";
import { SchedulesPlugin } from "./index.js";
import { SCHEDULE_SOURCE_LABEL } from "./Schedules.js";
import {
  SCHEDULE_CREATE_TOOL,
  SCHEDULE_DELETE_TOOL,
  SCHEDULE_LIST_TOOL,
  SCHEDULE_UPDATE_TOOL,
} from "./names.js";
import { createScheduleTools } from "./scheduleTools.js";
import type { ScheduleRow } from "./records.js";

const REPLY = "收到定时任务";

class ScheduleModel extends Model<{ signal?: AbortSignal; onopen?: () => void }> {
  readonly id = "schedule-model";
  readonly declaration: ModelDeclaration = { input: ["text"], tools: true };

  constructor(readonly options: EndpointModelOptions) {
    super();
  }

  async *run(
    _request: ChatRequest,
    init?: { signal?: AbortSignal; onopen?: () => void },
  ): AsyncIterable<AgentNS.Delta> {
    init?.onopen?.();
    yield { content: REPLY };
  }

  protected formatBody(): unknown {
    throw new Error("ScheduleModel overrides run");
  }
  protected async post(): Promise<AsyncIterable<unknown>> {
    throw new Error("ScheduleModel overrides run");
  }
  protected async *formatStream(): AsyncIterable<AgentNS.Delta> {
    throw new Error("ScheduleModel overrides run");
  }
  protected formatError(error: unknown): never {
    throw error;
  }
}

const SCHEDULE_FAMILY = "test-schedules";
MODEL_FAMILIES[SCHEDULE_FAMILY] = ScheduleModel;

const SCHEDULE_CONFIG = {
  version: 2,
  endpoints: [{ id: "schedule-endpoint", base_url: "http://127.0.0.1:1/v1", api_key: "" }],
  text_models: [
    {
      id: "schedule-model",
      endpoint_id: "schedule-endpoint",
      model_name: "schedule-model",
      family: SCHEDULE_FAMILY,
    },
  ],
};

interface Bench {
  readonly root: string;
  readonly app: App;
  readonly store: MemoryStore;
  readonly cwd: string;
  readonly workspace_id: string;
  readonly session_id: string;
  readonly now: { value: number };
  readonly events: { name: string; [key: string]: unknown }[];
  dispose(): Promise<void>;
}

const opened: { readonly root: string; readonly app: App }[] = [];

afterEach(async () => {
  for (const one of opened.splice(0)) {
    try {
      await one.app.stop();
    } catch {}
    await rm(one.root, { recursive: true, force: true });
  }
});

async function bench(existing?: {
  readonly root: string;
  readonly store: MemoryStore;
  readonly now: { value: number };
}): Promise<Bench> {
  const root = existing?.root ?? (await tempDir("agents-schedules-"));
  const cwd = join(root, "project");
  await mkdir(cwd, { recursive: true });
  const paths = { ...pathsFor(join(root, "data")), homeDir: join(root, "home") };
  await mkdir(paths.agentsDir, { recursive: true });
  await writeFile(
    join(paths.agentsDir, "default.json"),
    JSON.stringify({
      version: 2,
      id: "default",
      name: "Schedules testbed",
      messages: [{ role: "system", content: "You are the schedules testbed assistant." }],
      custom: true,
      permissions: {
        tools: { allow: ["*"] },
        skills: { allow: [] },
        mcps: { allow: [] },
      },
    }),
    "utf-8",
  );
  await writeSettings(paths, JSON.stringify({ default_model: "schedule-model" }));

  const now = existing?.now ?? { value: Date.UTC(2024, 0, 1, 0, 0) };
  const events: { name: string; [key: string]: unknown }[] = [];
  const app = new App({
    without: ["sqlite-store", "file-blobs"],
    paths,
    seed: testSeed(),
    clock: { now: () => now.value },
    log: { info: () => undefined, warn: () => undefined, error: () => undefined },
  });
  const store = existing?.store ?? new MemoryStore();
  app.use(new MemoryStorePlugin(store));
  app.use(new MemoryBlobsPlugin(new MemoryBlobs()));
  app.use(new SchedulesPlugin());
  await seedCatalog(paths, SCHEDULE_CONFIG);
  await app.start();
  app.on("schedule.changed", (event) => events.push({ ...event }));
  opened.push({ root, app });

  const workspace = await app.workspaces.ensure(cwd);
  const row = await app.sessions.create({ workspace_id: workspace.id, agent_id: "default" });
  return {
    root,
    app,
    store,
    cwd,
    workspace_id: workspace.id,
    session_id: row.id,
    now,
    events,
    dispose: async () => {
      await app.stop();
    },
  };
}

async function scheduleMessagesIn(app: App, session_id: string, content: string) {
  return (await app.store.sessionMessages.listBySession(session_id)).filter(
    (message) => message.content === content,
  );
}

describe("定时任务的增删改查与校验", () => {
  it("创建、列表、修改、删除：字段齐全，事件记下每次变更", async () => {
    const bed = await bench();
    const created = await bed.app.schedules.create({
      target: { kind: "session", session_id: bed.session_id },
      message: "看盘",
      rule: { kind: "every", every: 60_000 },
      created_by: bed.session_id,
    });
    expect(created).toMatchObject({
      created_by: bed.session_id,
      missed: "once",
      enabled: true,
      next_run_at: bed.now.value + 60_000,
      last_run_at: null,
      last_status: null,
      last_error: null,
    });
    expect((await bed.app.schedules.list()).map((row) => row.id)).toEqual([created.id]);

    const updated = await bed.app.schedules.update(created.id, {
      message: "开盘前看舆情",
      enabled: false,
      missed: "skip",
    });
    expect(updated).toMatchObject({
      message: "开盘前看舆情",
      enabled: false,
      missed: "skip",
    });
    expect(updated.next_run_at).toBe(created.next_run_at);

    const enabledAgain = await bed.app.schedules.update(created.id, { enabled: true });
    expect(enabledAgain.enabled).toBe(true);

    expect(await bed.app.schedules.delete(created.id)).toBe(true);
    expect(await bed.app.schedules.delete(created.id)).toBe(false);
    expect(await bed.app.schedules.list()).toEqual([]);
    expect(bed.events.map((event) => event.action)).toEqual([
      "created",
      "updated",
      "updated",
      "deleted",
    ]);
  });

  it("不合法的规则与目标被拒绝：一次性过去时间、坏 cron、未知时区、不存在的工作区", async () => {
    const bed = await bench();
    const base = {
      target: { kind: "session" as const, session_id: bed.session_id },
      message: "x",
    };
    await expect(
      bed.app.schedules.create({ ...base, rule: { kind: "at", at: bed.now.value } }),
    ).rejects.toThrow(HostError);
    await expect(
      bed.app.schedules.create({ ...base, rule: { kind: "cron", expr: "* * *", tz: "UTC" } }),
    ).rejects.toThrow(HostError);
    await expect(
      bed.app.schedules.create({
        ...base,
        rule: { kind: "cron", expr: "* * * * *", tz: "Nowhere/Nope" },
      }),
    ).rejects.toThrow(HostError);
    await expect(
      bed.app.schedules.create({ ...base, rule: { kind: "every", every: 0 } }),
    ).rejects.toThrow(HostError);
    await expect(
      bed.app.schedules.create({
        target: { kind: "new-session", workspace_id: "missing", agent_id: null },
        message: "x",
        rule: { kind: "every", every: 1000 },
      }),
    ).rejects.toThrow(HostError);
    await expect(
      bed.app.schedules.create({
        target: { kind: "new-session", workspace_id: bed.workspace_id, agent_id: "missing" },
        message: "x",
        rule: { kind: "every", every: 1000 },
      }),
    ).rejects.toThrow(HostError);
    await expect(bed.app.schedules.update("nope", { message: "x" })).rejects.toThrow(HostError);
  });
});

describe("调度执行", () => {
  it("到点触发：唤醒目标会话、高优先级投递、idempotency key 带任务与预定时刻、next_run 前移", async () => {
    const bed = await bench();
    const at = bed.now.value + 10_000;
    const row = await bed.app.schedules.create({
      target: { kind: "session", session_id: bed.session_id },
      message: "提醒我喝水",
      rule: { kind: "every", every: 60_000 },
    });
    await bed.app.store.schedules.put({ ...row, next_run_at: at });

    bed.now.value = at;
    await bed.app.schedules.tick(at);

    expect(await bed.app.sessions.row(bed.session_id)).toBeDefined();
    expect(bed.app.sessions.get(bed.session_id)).toBeDefined();
    const landed = await scheduleMessagesIn(bed.app, bed.session_id, "提醒我喝水");
    expect(landed).toHaveLength(1);
    expect(landed[0]?.source).toEqual({ kind: "system", label: SCHEDULE_SOURCE_LABEL });
    expect(landed[0]?.key).toBe(`schedule:${row.id}:${at}`);

    const after = await bed.app.schedules.get(row.id);
    expect(after).toMatchObject({
      last_run_at: at,
      last_status: "ok",
      last_error: null,
      next_run_at: at + 60_000,
      enabled: true,
    });
    expect(
      bed.events.some((event) => event.name === "schedule.changed" && event.action === "fired"),
    ).toBe(true);
  });

  it("一次性任务触发后停用，next_run_at 为 null", async () => {
    const bed = await bench();
    const at = bed.now.value + 5_000;
    const row = await bed.app.schedules.create({
      target: { kind: "session", session_id: bed.session_id },
      message: "只此一次",
      rule: { kind: "at", at },
    });
    bed.now.value = at;
    await bed.app.schedules.tick(at);
    expect(await bed.app.schedules.get(row.id)).toMatchObject({
      enabled: false,
      next_run_at: null,
      last_status: "ok",
    });
  });

  it("目标会话已删除：停用任务并记原因", async () => {
    const bed = await bench();
    const at = bed.now.value + 5_000;
    const row = await bed.app.schedules.create({
      target: { kind: "session", session_id: bed.session_id },
      message: "发给已删会话",
      rule: { kind: "every", every: 60_000 },
    });
    await bed.app.store.schedules.put({ ...row, next_run_at: at });
    await bed.app.sessions.delete(bed.session_id);

    bed.now.value = at;
    await bed.app.schedules.tick(at);

    const after = await bed.app.schedules.get(row.id);
    expect(after?.enabled).toBe(false);
    expect(after?.next_run_at).toBeNull();
    expect(after?.last_status).toBe("error");
    expect(after?.last_error).toContain(bed.session_id);
  });

  it("新建会话目标：触发时开一个新会话并投递", async () => {
    const bed = await bench();
    const at = bed.now.value + 5_000;
    const row = await bed.app.schedules.create({
      target: {
        kind: "new-session",
        workspace_id: bed.workspace_id,
        agent_id: "default",
      },
      message: "每天开一个新会话汇总",
      rule: { kind: "at", at },
    });
    bed.now.value = at;
    await bed.app.schedules.tick(at);

    const rows = await bed.app.store.sessions.list();
    expect(rows).toHaveLength(2);
    const created = rows.find((one) => one.id !== bed.session_id);
    expect(created?.workspace_id).toBe(bed.workspace_id);
    expect(created?.agent_id).toBe("default");
    const landed = await scheduleMessagesIn(bed.app, created!.id, "每天开一个新会话汇总");
    expect(landed).toHaveLength(1);
    expect(landed[0]?.key).toBe(`schedule:${row.id}:${at}`);
    expect(landed[0]?.source).toEqual({ kind: "system", label: SCHEDULE_SOURCE_LABEL });
  });

  it("错过策略：宽限期内 once 补跑、skip 跳过，超过宽限期一律跳过", async () => {
    const bed = await bench();
    const make = async (missed: "once" | "skip", next: number, label: string) => {
      const row = await bed.app.schedules.create({
        target: { kind: "session", session_id: bed.session_id },
        message: label,
        rule: { kind: "every", every: 600_000 },
        missed,
      });
      const placed = { ...row, next_run_at: next };
      await bed.app.store.schedules.put(placed);
      return placed;
    };

    const due = bed.now.value + 10_000;
    const onceInGrace = await make("once", due, "宽限期补跑");
    const skipInGrace = await make("skip", due, "宽限期跳过");
    const onceLate = await make("once", due - 6 * 60_000, "超过宽限期");

    bed.now.value = due;
    await bed.app.schedules.tick(due);

    expect((await bed.app.schedules.get(onceInGrace.id))?.last_status).toBe("ok");
    expect(await scheduleMessagesIn(bed.app, bed.session_id, "宽限期补跑")).toHaveLength(1);
    expect((await bed.app.schedules.get(skipInGrace.id))?.last_status).toBe("skipped");
    expect(await scheduleMessagesIn(bed.app, bed.session_id, "宽限期跳过")).toEqual([]);
    expect((await bed.app.schedules.get(onceLate.id))?.last_status).toBe("skipped");
    expect(await scheduleMessagesIn(bed.app, bed.session_id, "超过宽限期")).toEqual([]);
  });

  it("系统挂起后恢复：超宽限期的 once 档期补跑一次，skip 仍跳过", async () => {
    const bed = await bench();
    const due = bed.now.value - 6 * 60_000;
    const make = async (missed: "once" | "skip", label: string) => {
      const row = await bed.app.schedules.create({
        target: { kind: "session", session_id: bed.session_id },
        message: label,
        rule: { kind: "every", every: 600_000 },
        missed,
      });
      const placed = { ...row, next_run_at: due };
      await bed.app.store.schedules.put(placed);
      return placed;
    };
    const once = await make("once", "挂起后补跑");
    const skip = await make("skip", "挂起后不补");

    await bed.app.schedules.tick(bed.now.value, { recovered: true });

    expect((await bed.app.schedules.get(once.id))?.last_status).toBe("ok");
    expect(await scheduleMessagesIn(bed.app, bed.session_id, "挂起后补跑")).toHaveLength(1);
    expect((await bed.app.schedules.get(skip.id))?.last_status).toBe("skipped");
    expect(await scheduleMessagesIn(bed.app, bed.session_id, "挂起后不补")).toEqual([]);
  });

  it("宿主启动：过期的 once 档期（过了宽限期）启动后的第一轮补跑一次，skip 仍跳过", async () => {
    const before = await bench();
    const past = before.now.value - 6 * 60_000;
    const make = async (missed: "once" | "skip", label: string) => {
      const row = await before.app.schedules.create({
        target: { kind: "session", session_id: before.session_id },
        message: label,
        rule: { kind: "every", every: 600_000 },
        missed,
      });
      await before.store.schedules.put({ ...row, next_run_at: past });
      return row;
    };
    const once = await make("once", "启动后补跑");
    const skip = await make("skip", "启动后不补");
    const root = before.root;
    const store = before.store;
    const now = before.now;
    await before.app.stop();
    opened.splice(
      opened.findIndex((one) => one.app === before.app),
      1,
    );

    const targetId = before.session_id;
    const after = await bench({ root, store, now });
    await until(
      async () => (await scheduleMessagesIn(after.app, targetId, "启动后补跑")).length > 0,
      "启动后的第一轮把过期的 once 档期补跑了",
    );
    expect((await after.app.schedules.get(once.id))?.last_status).toBe("ok");
    expect((await after.app.schedules.get(skip.id))?.last_status).toBe("skipped");
    expect(await scheduleMessagesIn(after.app, targetId, "启动后不补")).toEqual([]);
  });

  it("重启恢复：重新装配后仍从存储里接上未完成的任务", async () => {
    const before = await bench();
    const at = before.now.value + 5_000;
    const created = await before.app.schedules.create({
      target: { kind: "session", session_id: before.session_id },
      message: "重启后还要跑",
      rule: { kind: "every", every: 60_000 },
    });
    const placed: ScheduleRow = { ...created, next_run_at: at };
    await before.store.schedules.put(placed);
    const root = before.root;
    const store = before.store;
    const now = before.now;
    await before.app.stop();
    opened.splice(
      opened.findIndex((one) => one.app === before.app),
      1,
    );

    const targetId = before.session_id;
    const after = await bench({ root, store, now });
    expect((await after.app.schedules.list()).map((one) => one.id)).toContain(created.id);
    now.value = at;
    await after.app.schedules.tick(at);
    expect(await scheduleMessagesIn(after.app, targetId, "重启后还要跑")).toHaveLength(1);
    expect((await after.app.schedules.get(created.id))?.last_status).toBe("ok");
  });
});

describe("tRPC 路由与 agent 工具", () => {
  it("路由：创建、列表、更新、删除与错误码", async () => {
    const bed = await bench();
    const router = createHostApiRouter([scheduleRoutes]);
    const token = (await bed.app.credentials.create("test")).token;
    const caller = router.createCaller({
      app: bed.app,
      token,
      signal: new AbortController().signal,
    }) as unknown as {
      schedule: {
        create(input: unknown): Promise<{ schedule: ScheduleRow }>;
        list(): Promise<{ schedules: ScheduleRow[] }>;
        update(input: unknown): Promise<{ schedule: ScheduleRow }>;
        delete(input: unknown): Promise<{ changed: boolean }>;
      };
    };

    const created = await caller.schedule.create({
      message: "每天收盘汇总",
      target: { kind: "session", session_id: bed.session_id },
      rule: { kind: "cron", expr: "0 15 * * 1-5", tz: "Asia/Shanghai" },
    });
    expect(created.schedule.created_by).toBeNull();
    expect(created.schedule.next_run_at).toBe(
      Date.UTC(2024, 0, 1, 7, 0), // 2024-01-01 15:00 Asia/Shanghai
    );
    expect((await caller.schedule.list()).schedules.map((row) => row.id)).toContain(
      created.schedule.id,
    );
    const updated = await caller.schedule.update({
      id: created.schedule.id,
      enabled: false,
    });
    expect(updated.schedule.enabled).toBe(false);
    expect((await caller.schedule.delete({ id: created.schedule.id })).changed).toBe(true);

    await expect(caller.schedule.update({ id: "missing", enabled: false })).rejects.toMatchObject({
      cause: expect.objectContaining({ code: "schedule-missing" }),
    });
  });

  it("工具：默认目标是调用方会话；列表、修改、删除只认自己创建的任务", async () => {
    const bed = await bench();
    const other = await bed.app.sessions.create({
      workspace_id: bed.workspace_id,
      agent_id: "default",
    });
    const tools = createScheduleTools(bed.app);
    const tool = (name: string) => tools.find((one) => one.name === name)!;
    const ctx = toolContext({ cwd: bed.cwd, session_id: bed.session_id });
    const otherCtx = toolContext({ cwd: bed.cwd, session_id: other.id });

    const createdRaw = await tool(SCHEDULE_CREATE_TOOL).call(
      {
        message: "给自己定个提醒",
        target: "self",
        at: bed.now.value + 60_000,
        every: null,
        cron: null,
        timezone: null,
        missed: null,
        agent_id: null,
      },
      ctx,
    );
    const created = JSON.parse(String(createdRaw)) as {
      created: boolean;
      schedule: ScheduleRow;
    };
    expect(created.created).toBe(true);
    expect(created.schedule.created_by).toBe(bed.session_id);
    expect(created.schedule.target).toEqual({ kind: "session", session_id: bed.session_id });

    const mine = JSON.parse(String(await tool(SCHEDULE_LIST_TOOL).call({}, ctx))) as {
      schedules: ScheduleRow[];
    };
    expect(mine.schedules.map((one) => one.id)).toEqual([created.schedule.id]);
    const theirs = JSON.parse(String(await tool(SCHEDULE_LIST_TOOL).call({}, otherCtx))) as {
      schedules: ScheduleRow[];
    };
    expect(theirs.schedules).toEqual([]);

    const deniedUpdate = JSON.parse(
      String(
        await tool(SCHEDULE_UPDATE_TOOL).call(
          { schedule_id: created.schedule.id, message: "不该改成这样" },
          otherCtx,
        ),
      ),
    ) as { found: boolean };
    expect(deniedUpdate.found).toBe(false);
    const deniedDelete = JSON.parse(
      String(await tool(SCHEDULE_DELETE_TOOL).call({ schedule_id: created.schedule.id }, otherCtx)),
    ) as { found: boolean };
    expect(deniedDelete.found).toBe(false);

    const updated = JSON.parse(
      String(
        await tool(SCHEDULE_UPDATE_TOOL).call(
          { schedule_id: created.schedule.id, message: "换个内容", enabled: false },
          ctx,
        ),
      ),
    ) as { found: boolean; schedule: ScheduleRow };
    expect(updated.found).toBe(true);
    expect(updated.schedule.message).toBe("换个内容");
    expect(updated.schedule.enabled).toBe(false);

    const deleted = JSON.parse(
      String(await tool(SCHEDULE_DELETE_TOOL).call({ schedule_id: created.schedule.id }, ctx)),
    ) as { found: boolean; deleted: boolean };
    expect(deleted).toMatchObject({ found: true, deleted: true });

    const newSessionRaw = await tool(SCHEDULE_CREATE_TOOL).call(
      {
        message: "开新会话干活",
        target: "new-session",
        at: null,
        every: 60_000,
        cron: null,
        timezone: null,
        missed: "skip",
        agent_id: null,
      },
      ctx,
    );
    const newSession = JSON.parse(String(newSessionRaw)) as { schedule: ScheduleRow };
    expect(newSession.schedule.target).toEqual({
      kind: "new-session",
      workspace_id: bed.workspace_id,
      agent_id: "default",
    });
    expect(newSession.schedule.missed).toBe("skip");
  });

  it("来源声明所需域 schedules，一次性调用排除这四个工具", async () => {
    const bed = await bench();
    const source = new ScheduleSource(bed.app);
    const names = source.candidates().map((candidate) => candidate.name);
    expect(names).toEqual([
      SCHEDULE_CREATE_TOOL,
      SCHEDULE_LIST_TOOL,
      SCHEDULE_UPDATE_TOOL,
      SCHEDULE_DELETE_TOOL,
    ]);
    expect(source.candidates().every((candidate) => candidate.requires === "schedules")).toBe(true);

    const oneShot = assemble(bed.app, {
      cwd: bed.cwd,
      model: { input: ["text"], tools: true },
      permissions: {
        tools: { allow: ["*"] },
        skills: { allow: ["*"] },
        mcps: { allow: ["*"] },
      },
      shape: "one-shot",
    });
    const toolNames = oneShot.tools.map((tool) => tool.name);
    for (const name of names) expect(toolNames).not.toContain(name);
    const excluded = oneShot.report.filter((one) => one.why === "excluded").map((one) => one.name);
    for (const name of names) expect(excluded).toContain(name);
  });
});
