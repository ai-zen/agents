import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { App, type Paths } from "../../app/App.js";
import { AGENT_RELOADED_NOTICE_CODE } from "../agents/reload.js";
import { BuiltinToolsPlugin } from "../builtin-tools/index.js";
import { MemoryBlobs } from "../memory-blobs/MemoryBlobs.js";
import { MemoryStore } from "../memory-store/MemoryStore.js";
import { pathsUnder, tempDir, testSeed, toolContext } from "../../../test/bed.js";
import { projectSettingsFile } from "./file.js";
import type { SettingRowWithLayer } from "./Settings.js";
import { MemoryStorePlugin } from "../memory-store/index.js";
import { MemoryBlobsPlugin } from "../memory-blobs/index.js";

const opened: { readonly root: string; readonly app: App }[] = [];

afterEach(async () => {
  for (const one of opened.splice(0)) {
    await one.app.stop().catch(() => undefined);
    await rm(one.root, { recursive: true, force: true });
  }
});

interface Bench {
  readonly root: string;
  readonly app: App;
  readonly paths: Paths;
  readonly warnings: string[];
  readonly errors: string[];

  readonly userFile: string;
}

async function bench(userText = ""): Promise<Bench> {
  const root = await tempDir("agents-project-settings-");
  const paths = pathsUnder(root);
  if (userText !== "") {
    await mkdir(dirname(paths.settingsFile), { recursive: true });
    await writeFile(paths.settingsFile, userText, "utf-8");
  }
  const warnings: string[] = [];
  const errors: string[] = [];
  const app = new App({
    without: ["sqlite-store", "file-blobs"],
    paths,
    log: {
      info: (line) => warnings.push(line),
      warn: (line) => warnings.push(line),
      error: (line) => errors.push(line),
    },
    seed: testSeed(),
  });
  app.use(new MemoryStorePlugin(new MemoryStore()));
  app.use(new MemoryBlobsPlugin(new MemoryBlobs()));
  app.use(new BuiltinToolsPlugin());
  await app.start();
  opened.push({ root, app });
  return { root, app, paths, warnings, errors, userFile: paths.settingsFile };
}

interface Project {
  readonly workspace_id: string;
  readonly cwd: string;
}

async function addProject(app: App, bench: Bench, name: string): Promise<Project> {
  const cwd = join(bench.root, "projects", name);
  await mkdir(cwd, { recursive: true });
  return { workspace_id: (await app.workspaces.ensure(cwd)).id, cwd };
}

async function writeProject(cwd: string, text: string): Promise<void> {
  const file = projectSettingsFile(cwd);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, text, "utf-8");
}

async function rowsOf(app: App, workspace_id?: string): Promise<readonly SettingRowWithLayer[]> {
  const input = workspace_id === undefined ? {} : { workspace_id };
  const settings = await app.settings.rowsOf(input?.workspace_id);
  return settings;
}

function rowOf(rows: readonly SettingRowWithLayer[], key: string): SettingRowWithLayer {
  const row = rows.find((one) => one.key === key);
  if (row === undefined) throw new Error(`表里没有「${key}」这个字段`);
  return row;
}

describe("两层按格合并：项目 → 数据根 → 默认", () => {
  it("① 同一台宿主两个项目：A 项目改一格不影响 B；B 那一份文件根本没有被建出来", async () => {
    const bed = await bench();
    const a = await addProject(bed.app, bed, "a");
    const b = await addProject(bed.app, bed, "b");
    await writeProject(a.cwd, '{\n  "max_tool_output": 100\n}\n');

    expect(rowOf(await rowsOf(bed.app, a.workspace_id), "max_tool_output")).toMatchObject({
      value: 100,
      layer: "workspace",
    });

    expect(rowOf(await rowsOf(bed.app, b.workspace_id), "max_tool_output")).toMatchObject({
      value: 32_768,
      layer: "default",
    });

    await expect(readFile(projectSettingsFile(b.cwd), "utf-8")).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect(bed.errors).toEqual([]);
  });

  it('② 项目有那一格 → 值取项目的、`layer: "workspace"`；没有 → 数据根、`"user"`；都没有 → 默认、`"default"`', async () => {
    const bed = await bench('{\n  "auto_title": false\n}\n');
    const a = await addProject(bed.app, bed, "a");
    await writeProject(a.cwd, '{\n  "max_tool_output": 4096\n}\n');

    const rows = await rowsOf(bed.app, a.workspace_id);
    expect(rowOf(rows, "max_tool_output")).toMatchObject({ value: 4096, layer: "workspace" });
    expect(rowOf(rows, "auto_title")).toMatchObject({ value: false, layer: "user" });
    expect(rowOf(rows, "language")).toMatchObject({ value: "en", layer: "default" });

    await writeProject(a.cwd, '{\n  "auto_title": true\n}\n');
    expect(rowOf(await rowsOf(bed.app, a.workspace_id), "auto_title")).toMatchObject({
      value: true,
      layer: "workspace",
    });

    const bare = await rowsOf(bed.app);
    expect(rowOf(bare, "auto_title")).toMatchObject({ value: false, layer: "user" });
    expect(bare.every((row) => row.layer !== "workspace")).toBe(true);
  });

  it("项目 id 在库里没有那一行：`settings.get` 当面拒（认不出的项目没有「它的设置」）", async () => {
    const bed = await bench();
    await expect(rowsOf(bed.app, "no-such-workspace")).rejects.toMatchObject({
      category: "not-found",
      code: "workspace-missing",
    });
  });
});

describe("项目层坏文件", () => {
  const broken = '{\n  "max_tool_output": 1,\n  "auto_title": oops\n}\n';

  it("③ 那一层一格都不生效（照数据根那一份跑）、点名那个文件与错处、文件一个字节不改、对该层写口拒写", async () => {
    const bed = await bench('{\n  "max_tool_output": 4096,\n  "language": "zh"\n}\n');
    const a = await addProject(bed.app, bed, "a");
    await writeProject(a.cwd, broken);

    const rows = await rowsOf(bed.app, a.workspace_id);
    expect(rowOf(rows, "max_tool_output")).toMatchObject({ value: 4096, layer: "user" });
    expect(rowOf(rows, "auto_title")).toMatchObject({ value: true, layer: "default" });
    expect(rowOf(rows, "language")).toMatchObject({ value: "zh", layer: "user" });

    const named = bed.errors.filter((line) => line.includes(projectSettingsFile(a.cwd)));
    expect(named).toHaveLength(1);
    expect(named[0]).toContain("第 3 行");

    expect(bed.errors.filter((line) => line.includes(bed.userFile))).toEqual([]);

    expect(await readFile(projectSettingsFile(a.cwd), "utf-8")).toBe(broken);

    await expect(
      bed.app.settings.write({
        key: "language",
        value: "en",
        layer: "workspace",
        workspace_id: a.workspace_id,
      }),
    ).rejects.toMatchObject({ category: "invalid-params", code: "config-unreadable" });
    await expect(
      bed.app.settings.write({
        key: "language",
        value: "en",
        layer: "workspace",
        workspace_id: a.workspace_id,
      }),
    ).rejects.toThrow(named[0] ?? "");
    expect(await readFile(projectSettingsFile(a.cwd), "utf-8")).toBe(broken);

    await rowsOf(bed.app, a.workspace_id);
    expect(bed.errors.filter((line) => line.includes(projectSettingsFile(a.cwd)))).toHaveLength(1);
  }, 30_000);
});

describe("未知键：两个文件各点名一次", () => {
  it("④ 同一个键被两份文件写着：各按自己那一份点名一次；重读不再说", async () => {
    const bed = await bench('{\n  "polInterval": 5000,\n  "language": "zh"\n}\n');
    const a = await addProject(bed.app, bed, "a");
    await writeProject(a.cwd, '{\n  "polInterval": 5000,\n  "auto_title": false\n}\n');

    const rows = await rowsOf(bed.app, a.workspace_id);

    expect(rowOf(rows, "language")).toMatchObject({ value: "zh", layer: "user" });

    const said = bed.warnings.filter((line) => line.includes("polInterval"));
    expect(said).toHaveLength(2);
    expect(said[0]).toContain(bed.userFile);
    expect(said[1]).toContain(projectSettingsFile(a.cwd));
    expect(said.every((line) => line.includes("是未知字段，已忽略"))).toBe(true);

    await rowsOf(bed.app, a.workspace_id);
    expect(bed.warnings.filter((line) => line.includes("polInterval"))).toHaveLength(2);

    expect(await readFile(projectSettingsFile(a.cwd), "utf-8")).toContain('"polInterval": 5000');
  });
});

describe("写口只碰目标那一层", () => {
  it('⑤ `settings.set{layer:"workspace"}` 只动项目那一份（数据根那一份逐字节不变），`null` 只从那一层删', async () => {
    const userText =
      '{\n  // 数据根那份配置：一个字都不该被这一次写入动到\n  "language": "zh",\n  "max_tool_output": 4096,\n}\n';
    const bed = await bench(userText);
    const a = await addProject(bed.app, bed, "a");
    await writeProject(a.cwd, '{\n  "auto_title": false\n}\n');
    const first = await bed.app.settings.write({
      key: "max_tool_output",
      value: 100,
      layer: "workspace",
      workspace_id: a.workspace_id,
    });
    expect(rowOf(first, "max_tool_output")).toMatchObject({
      value: 100,
      layer: "workspace",
    });

    expect(await readFile(bed.userFile, "utf-8")).toBe(userText);

    expect(await readFile(projectSettingsFile(a.cwd), "utf-8")).toBe(
      ["{", '  "auto_title": false,', '  "max_tool_output": 100', "}", ""].join("\n"),
    );

    const second = await bed.app.settings.write({
      key: "max_tool_output",
      value: null,
      layer: "workspace",
      workspace_id: a.workspace_id,
    });
    expect(rowOf(second, "max_tool_output")).toMatchObject({ value: 4096, layer: "user" });
    expect(await readFile(bed.userFile, "utf-8")).toBe(userText);

    expect(await readFile(projectSettingsFile(a.cwd), "utf-8")).toBe(
      ["{", '  "auto_title": false,', "}", ""].join("\n"),
    );

    const projectText = await readFile(projectSettingsFile(a.cwd), "utf-8");
    await bed.app.settings.write({ key: "auto_title", value: true });
    expect(await readFile(projectSettingsFile(a.cwd), "utf-8")).toBe(projectText);
    expect(await readFile(bed.userFile, "utf-8")).toContain('"auto_title": true');
  });

  it('`layer: "workspace"` 不给 `workspace_id`：`invalid-params`（不知道是哪个项目就不知道改哪一份）', async () => {
    const bed = await bench();
    const a = await addProject(bed.app, bed, "a");
    await expect(
      bed.app.settings.write({ key: "language", value: "zh", layer: "workspace" }),
    ).rejects.toMatchObject({ category: "invalid-params", code: "input-invalid" });

    await expect(readFile(projectSettingsFile(a.cwd), "utf-8")).rejects.toMatchObject({
      code: "ENOENT",
    });
  });
});

describe("真读口按项目那一份生效", () => {
  it("⑥ 同一段会话里：中断策略与 `max_tool_output` 读的是这个项目那一层，另一个项目读它自己那一份", async () => {
    const bed = await bench('{\n  "default_model": "test-model"\n}\n');
    const a = await addProject(bed.app, bed, "a");
    const b = await addProject(bed.app, bed, "b");
    await writeProject(a.cwd, '{\n  "aborted_strategy": "drop",\n  "max_tool_output": 100\n}\n');

    const wakeIn = async (
      project: Project,
    ): Promise<Awaited<ReturnType<App["sessions"]["wake"]>>> => {
      const row = await bed.app.sessions.create({
        workspace_id: project.workspace_id,
        agent_id: "default",
      });
      await bed.app.sessions.patch(row.id, { name: `会话 ${row.id}`, name_source: "user" });
      return await bed.app.sessions.wake(row.id);
    };

    const sessionA = await wakeIn(a);
    const sessionB = await wakeIn(b);
    expect(sessionA.agent.aborted_strategy).toBe("drop");
    expect(sessionB.agent.aborted_strategy).toBe("keep");

    const command = `${JSON.stringify(process.execPath)} -e "console.log('x'.repeat(300))"`;
    const run = async (
      session: Awaited<ReturnType<App["sessions"]["wake"]>>,
      cwd: string,
    ): Promise<string> => {
      const tool = session.agent.tools.find((one) => one.name === "exec");
      if (tool === undefined) throw new Error("这个会话的装配里没有 exec 那个工具");
      const result = await tool.call(
        { command, timeout: 9_000 },
        toolContext({ cwd, session_id: session.id }),
      );
      return JSON.stringify(result);
    };

    const outA = await run(sessionA, a.cwd);
    expect(outA).toContain("outputTooLarge");
    expect(outA).toContain("exceeds the limit of 100 characters");
    const outB = await run(sessionB, b.cwd);
    expect(outB).not.toContain("outputTooLarge");
    expect(outB).toContain("x".repeat(300));
  }, 60_000);
});

describe("语言按项目那一份说", () => {
  it("⑦ 同一台宿主两个项目、语言不同：各自的句子是各自那一句（界面那一句与错误那一句）", async () => {
    const bed = await bench('{\n  "default_model": "test-model",\n  "language": "zh"\n}\n');
    const a = await addProject(bed.app, bed, "a");
    const b = await addProject(bed.app, bed, "b");
    await writeProject(b.cwd, '{\n  "language": "en"\n}\n');

    const wakeIn = async (
      project: Project,
    ): Promise<Awaited<ReturnType<App["sessions"]["wake"]>>> => {
      const row = await bed.app.sessions.create({
        workspace_id: project.workspace_id,
        agent_id: "default",
      });
      await bed.app.sessions.patch(row.id, { name: `会话 ${row.id}`, name_source: "user" });
      return await bed.app.sessions.wake(row.id);
    };
    const sessionA = await wakeIn(a);
    const sessionB = await wakeIn(b);

    await bed.app.agents.update("default", { name: "新名字" });
    const noticeOf = async (session_id: string): Promise<string> =>
      (await bed.app.notices.list(session_id)).find(
        (one) => one.code === AGENT_RELOADED_NOTICE_CODE,
      )?.message ?? "";
    expect(await noticeOf(sessionA.id)).toContain("助手定义「新名字」已更新");
    expect(await noticeOf(sessionB.id)).toContain('The agent definition "新名字" has been updated');

    const askIn = (session_id: string): string =>
      bed.app.forms.askAwaitable({
        session_id,
        message: "填一格",
        requestedSchema: {
          type: "object",
          properties: { note: { type: "string" } },
          required: ["note"],
        },
        blocking: false,
        buttons: [],
      }).request.id;
    const bad = { action: "accept" as const, content: {} };
    await expect(bed.app.forms.answer(askIn(sessionA.id), bad)).rejects.toThrow(/答复不符合要求/);
    await expect(bed.app.forms.answer(askIn(sessionB.id), bad)).rejects.toThrow(
      /does not satisfy the form/,
    );

    expect(bed.app.translator.t("Choose a handoff method")).toBe("请选择交接方式");
  }, 60_000);
});

describe("删实体：各层里指着它的默认项跟着清或改指", () => {
  it("⑧ 项目那一份写着某模型为默认 → 删那条模型 → 那一格改指同端点剩下的第一条；没写那一格的项目不动", async () => {
    const bed = await bench();
    const a = await addProject(bed.app, bed, "a");
    const b = await addProject(bed.app, bed, "b");
    await bed.app.models.createEndpoint({
      id: "ep",
      name: "EP",
      api_key: "",
      base_url: "http://127.0.0.1:1/v1",
      description: "",
    });
    for (const id of ["m-1", "m-2"]) {
      await bed.app.models.createTextModel({
        id,
        endpoint_id: "ep",
        model_name: id,
        family: "chat-completions",
      });
    }
    await writeProject(b.cwd, '{\n  "default_model": "m-2"\n}\n');

    await bed.app.models.removeTextModel("m-2");

    expect(await readFile(projectSettingsFile(b.cwd), "utf-8")).toBe(
      '{\n  "default_model": "m-1"\n}\n',
    );
    expect(rowOf(await rowsOf(bed.app, b.workspace_id), "default_model")).toMatchObject({
      value: "m-1",
      layer: "workspace",
    });

    expect(bed.app.settings.read<string | null>("default_model")).toBeNull();

    await expect(readFile(projectSettingsFile(a.cwd), "utf-8")).rejects.toMatchObject({
      code: "ENOENT",
    });
  }, 60_000);

  it("⑨ 项目那一份写着某助手为默认 → 删那条定义 → 那一格被清掉（读回数据根那一份的默认）", async () => {
    const bed = await bench();
    const b = await addProject(bed.app, bed, "b");
    await bed.app.agents.create({
      id: "extra",
      name: "Extra",
      messages: [{ role: "system", content: "你是 extra" }],
    });
    await writeProject(b.cwd, '{\n  "default_agent": "extra"\n}\n');

    await bed.app.agents.remove("extra");

    expect(await readFile(projectSettingsFile(b.cwd), "utf-8")).toBe("{\n}\n");
    expect(rowOf(await rowsOf(bed.app, b.workspace_id), "default_agent")).toMatchObject({
      value: "default",
      layer: "default",
    });
  }, 60_000);
});

describe("项目级旧键迁移", () => {
  it("工作区 .ai-zen/settings.json 里的 camel 键读得出并写回 snake", async () => {
    const bed = await bench();
    const a = await addProject(bed.app, bed, "legacy");
    await writeProject(a.cwd, '{\n  "maxToolOutput": 2048,\n  "language": "zh"\n}\n');

    const rows = await rowsOf(bed.app, a.workspace_id);
    expect(rowOf(rows, "max_tool_output")).toMatchObject({ value: 2048, layer: "workspace" });

    const text = await readFile(projectSettingsFile(a.cwd), "utf-8");
    expect(text).toContain('"max_tool_output": 2048');
    expect(text).not.toContain("maxToolOutput");
  }, 30_000);
});
