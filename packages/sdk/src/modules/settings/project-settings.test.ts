/**
 * 项目那一份 `settings.json`（施工单 `.ai-zen/pm-reports/project-settings-plan.md` 的那六条判据）：
 * 两层按格合并（项目 → 数据根 → 默认）、每格带 `layer`、写口只碰目标那一层、坏文件只废那一层、
 * 未知键每个文件各点名一次，以及**真读口按项目那一份生效**。
 *
 * 判据为什么是这六条：它们各自对应一条会静默错掉的事 —— 同一个项目的设置漏进别的项目、写口顺手把
 * 数据根那一份也改了、项目那一份手写错了把整台宿主的设置一起废掉、同一个未知键被两份文件互相吞掉
 * 点名、或者「设置里改了但跑的还是旧数」。这些事都不报错。
 *
 * 台面是一台真 `App`，两层都走盘上真文件（数据根那一份是 `paths.settingsFile`，项目那一份是
 * `<cwd>/.ai-zen/settings.json`）：判据里有一条是「数据根那一份逐字节不变」，内存替身说不了那句话。
 */
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { App, type Paths } from "../../app/App.js";
import { coreHandlers } from "../../link/coreProcedures.js";
import { DEFINITION_RELOADED_NOTICE_CODE } from "../definition/reload.js";
import { builtinTools } from "../../plugins/builtin-tools/index.js";
import { MemoryBlobs } from "../../store/MemoryBlobs.js";
import { MemoryStore } from "../../store/MemoryStore.js";
import { pathsUnder, tempDir, testSeed, toolContext } from "../../../test/bed.js";
import { projectSettingsFile } from "./file.js";
import { settingsHandlers } from "./procedures.js";
import type { SettingRowWithLayer } from "./Settings.js";

/** 起过的那几台与那几份临时目录：`afterEach` 逐个收 */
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
  /** 数据根那一份在盘上叫什么 */
  readonly userFile: string;
}

/**
 * 一份台面：一台真根（两层都走盘上真文件）、装了内置工具那一颗（真读口要它那把 `exec`）。
 *
 * `userText` 是数据根那一份 `settings.json` 的原文：起根之前写好，起根那一刻由 `App.start()` 读进去
 * —— 与产品里那一趟是同一趟。
 */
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
    store: new MemoryStore(),
    blobs: new MemoryBlobs(),
    paths,
    log: { warn: (line) => warnings.push(line), error: (line) => errors.push(line) },
    seed: testSeed(),
  });
  app.install(builtinTools);
  await app.start();
  opened.push({ root, app });
  return { root, app, paths, warnings, errors, userFile: paths.settingsFile };
}

interface Project {
  readonly workspaceId: string;
  readonly cwd: string;
}

/** 一个项目：建一行、把那个目录建出来，交回 id 与目录（`settings.json` 由用例自己写） */
async function addProject(app: App, bench: Bench, name: string): Promise<Project> {
  const cwd = join(bench.root, "projects", name);
  await mkdir(cwd, { recursive: true });
  return { workspaceId: app.workspaces.ensure(cwd).id, cwd };
}

/** 往一个项目那一份 `settings.json` 里原样写一份文本（人手的编辑：注释、尾逗号都算） */
async function writeProject(cwd: string, text: string): Promise<void> {
  const file = projectSettingsFile(cwd);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, text, "utf-8");
}

/** 这一层的整份表（`settings.get` 那一趟；不给 `workspaceId` 就是数据根那一层） */
async function rowsOf(app: App, workspaceId?: string): Promise<readonly SettingRowWithLayer[]> {
  const input = workspaceId === undefined ? {} : { workspaceId };
  const { settings } = await settingsHandlers(app)["settings.get"](input, { app });
  return settings;
}

/** 某一行交回的那一格（键认不出来就是用例写错了格名） */
function rowOf(rows: readonly SettingRowWithLayer[], key: string): SettingRowWithLayer {
  const row = rows.find((one) => one.key === key);
  if (row === undefined) throw new Error(`表里没有「${key}」这一格`);
  return row;
}

describe("两层按格合并：项目 → 数据根 → 默认", () => {
  it("① 同一台宿主两个项目：A 项目改一格不影响 B；B 那一份文件根本没有被建出来", async () => {
    const bed = await bench();
    const a = await addProject(bed.app, bed, "a");
    const b = await addProject(bed.app, bed, "b");
    await writeProject(a.cwd, '{\n  "maxToolOutput": 100\n}\n');

    expect(rowOf(await rowsOf(bed.app, a.workspaceId), "maxToolOutput")).toMatchObject({
      value: 100,
      layer: "workspace",
    });
    // 同一个宿主上的另一个项目：还是登记里那个默认（`testSeed` 的 32_768），一格都没被带着改
    expect(rowOf(await rowsOf(bed.app, b.workspaceId), "maxToolOutput")).toMatchObject({
      value: 32_768,
      layer: "default",
    });
    // 「文件不在就是没有这一层」：不建、也不报错
    await expect(readFile(projectSettingsFile(b.cwd), "utf-8")).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect(bed.errors).toEqual([]);
  });

  it("② 项目有那一格 → 值取项目的、`layer: \"workspace\"`；没有 → 数据根、`\"user\"`；都没有 → 默认、`\"default\"`", async () => {
    const bed = await bench('{\n  "autoTitle": false\n}\n');
    const a = await addProject(bed.app, bed, "a");
    await writeProject(a.cwd, '{\n  "maxToolOutput": 4096\n}\n');

    const rows = await rowsOf(bed.app, a.workspaceId);
    expect(rowOf(rows, "maxToolOutput")).toMatchObject({ value: 4096, layer: "workspace" });
    expect(rowOf(rows, "autoTitle")).toMatchObject({ value: false, layer: "user" });
    expect(rowOf(rows, "language")).toMatchObject({ value: "en", layer: "default" });

    // 同一个项目：项目那一份把数据根那一格压过去（同名的格项目赢）
    await writeProject(a.cwd, '{\n  "autoTitle": true\n}\n');
    expect(rowOf(await rowsOf(bed.app, a.workspaceId), "autoTitle")).toMatchObject({
      value: true,
      layer: "workspace",
    });

    // 不给 `workspaceId` 就是数据根那一层：没有项目语境，项目那一份一个字都不进来
    const bare = await rowsOf(bed.app);
    expect(rowOf(bare, "autoTitle")).toMatchObject({ value: false, layer: "user" });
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
  const broken = '{\n  "maxToolOutput": 1,\n  "autoTitle": oops\n}\n';

  it("③ 那一层一格都不生效（照数据根那一份跑）、点名那个文件与错处、文件一个字节不改、对该层写口拒写", async () => {
    const bed = await bench('{\n  "maxToolOutput": 4096,\n  "language": "zh"\n}\n');
    const a = await addProject(bed.app, bed, "a");
    await writeProject(a.cwd, broken);

    // 照数据根那一份跑：项目那一份另外两格（`maxToolOutput` / `autoTitle`）一格都不生效
    const rows = await rowsOf(bed.app, a.workspaceId);
    expect(rowOf(rows, "maxToolOutput")).toMatchObject({ value: 4096, layer: "user" });
    expect(rowOf(rows, "autoTitle")).toMatchObject({ value: true, layer: "default" });
    expect(rowOf(rows, "language")).toMatchObject({ value: "zh", layer: "user" });

    // 点名哪个文件、错在哪：一条，项的是项目那一份
    const named = bed.errors.filter((line) => line.includes(projectSettingsFile(a.cwd)));
    expect(named).toHaveLength(1);
    expect(named[0]).toContain("line 3");
    // 数据根那一份没被带下水（它自己一条错都没有）
    expect(bed.errors.filter((line) => line.includes(bed.userFile))).toEqual([]);
    // 文件一个字节不改（不恢复出厂、不「顺手修一下」）
    expect(await readFile(projectSettingsFile(a.cwd), "utf-8")).toBe(broken);

    // 对该层写口拒写：同一句（同一个文件、同一个错），盘上一个字节没动
    const handlers = settingsHandlers(bed.app);
    await expect(
      handlers["settings.set"](
        { key: "language", value: "en", layer: "workspace", workspaceId: a.workspaceId },
        { app: bed.app },
      ),
    ).rejects.toMatchObject({ category: "invalid-params", code: "config-unreadable" });
    await expect(
      handlers["settings.set"](
        { key: "language", value: "en", layer: "workspace", workspaceId: a.workspaceId },
        { app: bed.app },
      ),
    ).rejects.toThrow(named[0] ?? "");
    expect(await readFile(projectSettingsFile(a.cwd), "utf-8")).toBe(broken);

    // 重读不重复说那一句（会话每唤醒一次都读一遍项目那一份）
    await rowsOf(bed.app, a.workspaceId);
    expect(bed.errors.filter((line) => line.includes(projectSettingsFile(a.cwd)))).toHaveLength(1);
  }, 30_000);
});

describe("未知键：两个文件各点名一次", () => {
  it("④ 同一个键被两份文件写着：各按自己那一份点名一次；重读不再说", async () => {
    const bed = await bench('{\n  "polInterval": 5000,\n  "language": "zh"\n}\n');
    const a = await addProject(bed.app, bed, "a");
    await writeProject(a.cwd, '{\n  "polInterval": 5000,\n  "autoTitle": false\n}\n');

    // 数据根那一份在起根那一刻就点过名了
    expect(bed.warnings.filter((line) => line.includes("polInterval"))).toHaveLength(1);
    const rows = await rowsOf(bed.app, a.workspaceId);
    // 项目那一份点的是它自己那一条路径（不是被数据根那一份吞掉）
    expect(rowOf(rows, "language")).toMatchObject({ value: "zh", layer: "user" });

    const said = bed.warnings.filter((line) => line.includes("polInterval"));
    expect(said).toHaveLength(2);
    expect(said[0]).toContain(bed.userFile);
    expect(said[1]).toContain(projectSettingsFile(a.cwd));
    expect(said.every((line) => line.includes("unknown field, ignored"))).toBe(true);

    // 再读一遍（含再点名一次那个项目）：同一个文件里的同一个键不再说
    await rowsOf(bed.app, a.workspaceId);
    expect(bed.warnings.filter((line) => line.includes("polInterval"))).toHaveLength(2);
    // 未知键不删、不改写：两份文件都还在原地
    expect(await readFile(projectSettingsFile(a.cwd), "utf-8")).toContain('"polInterval": 5000');
  });
});

describe("写口只碰目标那一层", () => {
  it("⑤ `settings.set{layer:\"workspace\"}` 只动项目那一份（数据根那一份逐字节不变），`null` 只从那一层删", async () => {
    const userText = '{\n  // 数据根那一份：一个字都不该被这一次写入动到\n  "language": "zh",\n  "maxToolOutput": 4096,\n}\n';
    const bed = await bench(userText);
    const a = await addProject(bed.app, bed, "a");
    await writeProject(a.cwd, '{\n  "autoTitle": false\n}\n');
    const handlers = settingsHandlers(bed.app);

    const first = await handlers["settings.set"](
      { key: "maxToolOutput", value: 100, layer: "workspace", workspaceId: a.workspaceId },
      { app: bed.app },
    );
    expect(rowOf(first.settings, "maxToolOutput")).toMatchObject({ value: 100, layer: "workspace" });
    // 数据根那一份：注释、尾逗号、每一个字节都在原地
    expect(await readFile(bed.userFile, "utf-8")).toBe(userText);
    // 项目那一份：只多了那一行
    expect(await readFile(projectSettingsFile(a.cwd), "utf-8")).toBe(
      ['{', '  "autoTitle": false,', '  "maxToolOutput": 100', "}", ""].join("\n"),
    );

    // 恢复默认（`null`）＝从项目那一份里删掉那一格：数据根那一份那两格照旧
    const second = await handlers["settings.set"](
      { key: "maxToolOutput", value: null, layer: "workspace", workspaceId: a.workspaceId },
      { app: bed.app },
    );
    expect(rowOf(second.settings, "maxToolOutput")).toMatchObject({ value: 4096, layer: "user" });
    expect(await readFile(bed.userFile, "utf-8")).toBe(userText);
    // 删掉那一行之后剩下的是「另一个键带一个尾逗号」：JSONC 收尾逗号，`jsonc` 那一层不替用户动
    // 别的字节（与数据根那一层同一条规矩）
    expect(await readFile(projectSettingsFile(a.cwd), "utf-8")).toBe(
      ['{', '  "autoTitle": false,', "}", ""].join("\n"),
    );

    // 缺省那一层（不给 `layer`）还是数据根那一份：写它只动它，项目那一份一个字节不改
    const projectText = await readFile(projectSettingsFile(a.cwd), "utf-8");
    await handlers["settings.set"]({ key: "autoTitle", value: true }, { app: bed.app });
    expect(await readFile(projectSettingsFile(a.cwd), "utf-8")).toBe(projectText);
    expect(await readFile(bed.userFile, "utf-8")).toContain('"autoTitle": true');
  });

  it("`layer: \"workspace\"` 不给 `workspaceId`：`invalid-params`（不知道是哪个项目就不知道改哪一份）", async () => {
    const bed = await bench();
    const a = await addProject(bed.app, bed, "a");
    const handlers = settingsHandlers(bed.app);

    await expect(
      handlers["settings.set"]({ key: "language", value: "zh", layer: "workspace" }, { app: bed.app }),
    ).rejects.toMatchObject({ category: "invalid-params", code: "input-invalid" });
    // 一格都没写下去（项目那一份根本没被建出来）
    await expect(readFile(projectSettingsFile(a.cwd), "utf-8")).rejects.toMatchObject({
      code: "ENOENT",
    });
  });
});

describe("真读口按项目那一份生效", () => {
  it("⑥ 同一段会话里：中断策略与 `maxToolOutput` 读的是这个项目那一层，另一个项目读它自己那一份", async () => {
    const bed = await bench('{\n  "defaultModel": "test-model"\n}\n');
    const a = await addProject(bed.app, bed, "a");
    const b = await addProject(bed.app, bed, "b");
    await writeProject(
      a.cwd,
      '{\n  "abortedMessageStrategy": "drop",\n  "maxToolOutput": 100\n}\n',
    );

    /** 建一段会话并唤醒它（唤醒那一趟读项目那一份，装配出来的工具也按它取上限） */
    const wakeIn = async (project: Project): Promise<Awaited<ReturnType<App["sessions"]["wake"]>>> => {
      const row = bed.app.sessions.create({ workspaceId: project.workspaceId, agentId: "default" });
      bed.app.sessions.patch(row.id, { name: `会话 ${row.id}`, nameSource: "user" });
      return await bed.app.sessions.wake(row.id);
    };

    // 中断策略：A 项目写 `drop`，B 项目没有那一份 → 出厂 `keep`（`testSeed` 的 `abortedMessageStrategy`）
    const sessionA = await wakeIn(a);
    const sessionB = await wakeIn(b);
    expect(sessionA.agent.abortedMessageStrategy).toBe("drop");
    expect(sessionB.agent.abortedMessageStrategy).toBe("keep");

    // 工具输出上限：同一个宿主、同一条命令（300 个字符），A 项目按 100 截、B 项目按 32_768 放行
    const command = `${JSON.stringify(process.execPath)} -e "console.log('x'.repeat(300))"`;
    const run = async (
      session: Awaited<ReturnType<App["sessions"]["wake"]>>,
      cwd: string,
    ): Promise<string> => {
      const tool = session.agent.tools.find((one) => one.name === "exec");
      if (tool === undefined) throw new Error("这一段的装配里没有 exec 那一把工具");
      const result = await tool.call(
        { command, timeout: 9_000 },
        toolContext({ cwd, sessionId: session.id }),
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
    // 数据根那一份说中文（另带一个默认模型：这一段要唤醒起来）；B 项目那一份改说英文，A 没有那一份 → 跟数据根
    const bed = await bench('{\n  "defaultModel": "test-model",\n  "language": "zh"\n}\n');
    const a = await addProject(bed.app, bed, "a");
    const b = await addProject(bed.app, bed, "b");
    await writeProject(b.cwd, '{\n  "language": "en"\n}\n');

    /** 建一段会话并唤醒它（唤醒那一趟读项目那一份，此后这一段读的是它） */
    const wakeIn = async (project: Project): Promise<Awaited<ReturnType<App["sessions"]["wake"]>>> => {
      const row = bed.app.sessions.create({ workspaceId: project.workspaceId, agentId: "default" });
      bed.app.sessions.patch(row.id, { name: `会话 ${row.id}`, nameSource: "user" });
      return await bed.app.sessions.wake(row.id);
    };
    const sessionA = await wakeIn(a);
    const sessionB = await wakeIn(b);

    // 界面那一句：改一条定义 → 用着它的那几段各得一条通知
    await coreHandlers(bed.app)["config.agents.update"](
      { agentId: "default", change: { name: "改过的那一条" } },
      { app: bed.app },
    );
    const noticeOf = (sessionId: string): string =>
      bed.app.notices.list(sessionId).find((one) => one.code === DEFINITION_RELOADED_NOTICE_CODE)
        ?.message ?? "";
    expect(noticeOf(sessionA.id)).toContain("助手定义「改过的那一条」改过了");
    expect(noticeOf(sessionB.id)).toContain('The agent definition "改过的那一条" changed');

    // 错误那一句：告一张表、给一份不合那张表的答复（缺必填的那个字段）
    const askIn = (sessionId: string): string =>
      bed.app.forms.askAwaitable({
        sessionId,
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
    expect(() => bed.app.forms.answer(askIn(sessionA.id), bad)).toThrow(/答案不合这张表/);
    expect(() => bed.app.forms.answer(askIn(sessionB.id), bad)).toThrow(/does not fit the form/);

    // 没有项目语境的那一处（`app.translator.t`）读的还是数据根那一份
    expect(bed.app.translator.t("用哪种方式交接？")).toBe("用哪种方式交接？");
  }, 60_000);
});

describe("删实体：各层里指着它的默认项跟着清或改指", () => {
  it("⑧ 项目那一份写着某模型为默认 → 删那条模型 → 那一格改指同端点剩下的第一条；没写那一格的项目不动", async () => {
    const bed = await bench();
    const a = await addProject(bed.app, bed, "a");
    const b = await addProject(bed.app, bed, "b");
    const handlers = coreHandlers(bed.app);
    await handlers["models.endpoints.create"](
      {
        endpoint: {
          id: "ep",
          name: "EP",
          apiKey: "",
          baseUrl: "http://127.0.0.1:1/v1",
          description: "",
        },
      },
      { app: bed.app },
    );
    for (const id of ["m-1", "m-2"]) {
      await handlers["models.text.create"](
        { model: { id, endpointId: "ep", modelName: id, family: "chat-completions" } },
        { app: bed.app },
      );
    }
    await writeProject(b.cwd, '{\n  "defaultModel": "m-2"\n}\n');

    await handlers["models.text.delete"]({ id: "m-2" }, { app: bed.app });

    // B 项目那一份：那一格改指同端点剩下的第一条（同一份规则算出来的去处），文件其余字节不动
    expect(await readFile(projectSettingsFile(b.cwd), "utf-8")).toBe(
      '{\n  "defaultModel": "m-1"\n}\n',
    );
    expect(rowOf(await rowsOf(bed.app, b.workspaceId), "defaultModel")).toMatchObject({
      value: "m-1",
      layer: "workspace",
    });
    // 数据根那一份本来就没有这一格：不替它补一行
    expect(bed.app.settings.read<string | null>("defaultModel")).toBeNull();
    // A 项目那一份没有这一格：连文件都不建（不替用户做一个他没做过的决定）
    await expect(readFile(projectSettingsFile(a.cwd), "utf-8")).rejects.toMatchObject({
      code: "ENOENT",
    });
  }, 60_000);

  it("⑨ 项目那一份写着某助手为默认 → 删那条定义 → 那一格被清掉（读回数据根那一份的默认）", async () => {
    const bed = await bench();
    const b = await addProject(bed.app, bed, "b");
    const handlers = coreHandlers(bed.app);
    // 一条自己建的助手定义（`agents/extra.json`）：`defaultAgent` 指得着它
    await handlers["config.agents.create"](
      {
        definition: {
          id: "extra",
          name: "Extra",
          messages: [{ role: "system", content: "你是 extra" }],
        },
      },
      { app: bed.app },
    );
    await writeProject(b.cwd, '{\n  "defaultAgent": "extra"\n}\n');

    await handlers["config.agents.delete"]({ agentId: "extra" }, { app: bed.app });

    // 那一格从 B 项目那一份里被删掉：读回来的是数据根那一份（这里没写，就是登记里的默认 ——
    // `testSeed` 那一份出厂清单里的 `default`），不再指着那条已经删掉的定义
    expect(await readFile(projectSettingsFile(b.cwd), "utf-8")).toBe("{\n}\n");
    expect(rowOf(await rowsOf(bed.app, b.workspaceId), "defaultAgent")).toMatchObject({
      value: "default",
      layer: "default",
    });
  }, 60_000);
});
