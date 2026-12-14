/**
 * 用户工具的发现：扫那两个 `tools/` 目录，把每个 `.js` / `.mjs` **当模块求值**，交出它导出的那一把工具。
 *
 * 纯读盘加求值：不碰 `App`、不知道权限、不知道模型 —— 哪几个目录由调用方给（近的在前），收不收只由
 * 文件里的字节决定。四条产品事实落在这一段里（都是旧版 `usertools/discover.ts` 的原样）：
 *
 * - **一个 `.js` / `.mjs` 文件就是一把工具**，别的扩展名一概不看。文件名只是扫描的键与跨目录去重的
 *   键；工具在装配里的身份是**它自己导出的那个名字**（`tool.name`）—— 旧版报候选时用的就是
 *   `t.function.name`（`UserToolsScopePlugin.ts:36`），不是文件名。两者不一致不是错，只是名字从文件里来。
 * - **它是被 `import()` 进来求值的，不是读成文本交出去**（旧版 `discover.ts:237-241`）：文件顶层代码
 *   因此拥有宿主进程的全部权限。三条护栏也因此在（`ACCEPTANCE.md` 5.16）：没有 `export` 的文件连
 *   求值都不做、`process.exit`/`abort` 换成抛异常、`console.log` 改走 stderr、单个文件 5 秒没求值完
 *   就放弃。这三条是「怎么加载」的一部分，不是沙箱：真正的隔离是 MCP 的事。
 * - **一个坏文件只记一句、只跳过它自己**：语法错、顶层抛、没有 `export`、导出认不出，都只影响这一个
 *   文件，其余照旧收；一个工具都没有也不是错（这个目录本来可以不存在）。
 * - **跨目录同名先到先得，按文件名占位**：靠前那一层那一个说了算，远层同名的连求值都不做。占位发生在
 *   求值之前，于是一个坏掉的近层文件会把远层同名的那个挡在外面 —— 技能那边反过来（读成功才占名），
 *   两条规则不一致，这里保留用户工具这一条原样。
 *
 * 这里会出什么错：把「导出的形状不对」当成异常抛出去。装配那一侧对来源是 catch-all 的，一个坏文件
 * 让整趟发现抛错，这个来源这一趟就一个工具都没有了 —— 而界面上看不出是谁的问题。
 */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { type AgentNS, CallbackTool, type Tool, type ToolCallContext } from "@ai-zen/agents-core";

import { asRecord, describe } from "../../app/document.js";
import type { Clock, Log } from "../../app/ports.js";

/** 单个文件 import 的超时（毫秒）；`0` 表示不限。旧版同一个数（`ACCEPTANCE.md` 5.16） */
const DEFAULT_IMPORT_TIMEOUT_MS = 5000;

/** 发现这一步的参数 */
export interface DiscoverUserToolsOptions {
  /**
   * 时钟：换模块 URL 上那一格（`?t=`）用的。同一趟里两次发现要拿到盘上那一份最新的，
   * 而「现在几点」与仓里别处是同一只钟。
   */
  readonly clock: Clock;
  /** 日志那一格：坏文件与重复导出各记一句，写到哪儿由根上的那一格定 */
  readonly log: Log;
  /** 单文件求值的超时（毫秒），缺省 {@link DEFAULT_IMPORT_TIMEOUT_MS}；`0` 表示不限 */
  readonly importTimeoutMs?: number;
}

/**
 * 一个用户工具文件（求值成功的那一个）：文件身份 + 加载出来的实例。
 *
 * 为什么要成对给：`Tool` 自己不记「我是从哪个文件来的」，而「这个工具是哪个文件写的」是坏文件排查与
 * 界面上列目录时唯一的线索。让调用方拿着工具名去目录里再找一遍同名文件，就是第二套扫描规则
 * （旧版 `UserToolFile` 的同一段理由）。
 */
export interface UserToolFile {
  /** 文件名（不含扩展名）：跨目录去重的键，也是发现顺序的依据 */
  readonly name: string;
  /** 文件绝对路径（`<某个 tools 目录>/<name>.js|.mjs`） */
  readonly path: string;
  /** 文件导出的那把工具；它在装配里的身份是 `tool.name`，与文件名无关 */
  readonly tool: Tool;
}

/** 用户文件里那个回调的形状：参数是解析好的 JSON，第二格是完整 ctx（旧版 `CallbackTool` 同一口径） */
type UserToolCallback = (args: unknown, ctx: ToolCallContext) => unknown;

/**
 * 扫多个 `tools/` 目录，把每个 `.js` / `.mjs` 加载成 `Tool`。
 *
 * 目录按优先级从高到低传入：同名文件靠前的目录优先（先到先得）。按文件名排序扫描，同一份目录扫两趟
 * 给出同一个次序才好对账。不存在的目录只是「这里没有工具」，不是错。
 */
export async function discoverUserTools(
  dirs: readonly string[],
  options: DiscoverUserToolsOptions,
): Promise<UserToolFile[]> {
  // 文件名的占位跨目录共享：近层那一份先看到就先占住，远层同名的连读都不读
  const seenFiles = new Set<string>();
  // 工具名的占位按求值结果算：两个不同文件导出同一个名字时，装配拿那个名字判权，
  // 重复的候选只会让 `allowed` 里同一个名字出现两次
  const byToolName = new Map<string, string>();
  const items: UserToolFile[] = [];

  for (const dir of dirs) {
    for (const { name, ext } of await toolFilesIn(dir)) {
      if (seenFiles.has(name)) continue;
      seenFiles.add(name);

      const path = join(dir, name + ext);
      const tool = await loadToolFile(path, options);
      if (tool === undefined) continue;

      const taken = byToolName.get(tool.name);
      if (taken !== undefined) {
        options.log.warn(
          `[usertools] ${path} — tool name "${tool.name}" is already exported by ${taken}; skipped`,
        );
        continue;
      }
      byToolName.set(tool.name, path);
      items.push({ name, path, tool });
    }
  }

  return items;
}

/** 一个目录下要加载的那几个文件：只有 `.js` / `.mjs`，按文件名排；读不出来就是空的 */
async function toolFilesIn(dir: string): Promise<{ name: string; ext: ".js" | ".mjs" }[]> {
  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch {
    return [];
  }

  return entries
    .filter((file) => file.endsWith(".js") || file.endsWith(".mjs"))
    .map((file) => {
      const ext: ".js" | ".mjs" = file.endsWith(".mjs") ? ".mjs" : ".js";
      return { name: file.slice(0, -ext.length), ext };
    })
    .sort((left, right) => left.name.localeCompare(right.name));
}

/**
 * 从一个文件加载那把工具。三道护栏的顺序有意义（旧版同一段）：
 *
 * 1. 先做静态预检：没有 `export` 的文件根本不 `import` —— 连求值的机会都不给，它的顶层副作用
 *    因此一次都不会发生（放错目录的一次性脚本是真实发生过的事故）；
 * 2. 再装宿主护栏：求值期间 `process.exit` / `abort` 改成抛异常、`console.log/info/debug` 改指 stderr
 *    （stdout 属于宿主的界面）；
 * 3. 超时：顶层 `await` 永不 settle 的文件不再拖住这一趟。
 *
 * 求值失败与形状不对都在这里折成「记一句、跳过一个」：抛出去就是把一个坏文件变成整趟发现失败。
 */
async function loadToolFile(
  filepath: string,
  options: DiscoverUserToolsOptions,
): Promise<Tool | undefined> {
  if (!(await mayExportTool(filepath))) {
    options.log.warn(
      `[usertools] ${filepath} — no \`export\` in source — not a tool module, skipped without evaluating`,
    );
    return undefined;
  }

  const restore = installHostGuards();
  const outerImporting = importingFile;
  importingFile = filepath;
  try {
    // 时间戳防止模块缓存：同一趟里两次发现要拿到盘上那一份最新的
    const url = `${pathToFileURL(filepath).href}?t=${options.clock.now()}`;
    const mod = await importWithTimeout(url, options.importTimeoutMs ?? DEFAULT_IMPORT_TIMEOUT_MS);
    return adaptExport(mod, filepath, options);
  } catch (cause) {
    options.log.warn(`[usertools] ${filepath} — failed to load — ${describe(cause)}`);
    return undefined;
  } finally {
    importingFile = outerImporting;
    restore();
  }
}

/**
 * 工具模块的静态判据：ESM 里没有 `export` 就不可能导出工具。
 *
 * 这个预检把「放错目录的普通脚本」挡在求值之前。读不出来（权限 / 编码 / 不是普通文件）时放行：
 * 预检只为省掉明显的白跑，不该因为读不了文件就把正常工具挡住。
 */
const TOOL_MODULE_HINT = /\bexport\b/;

async function mayExportTool(filepath: string): Promise<boolean> {
  try {
    return TOOL_MODULE_HINT.test(await readFile(filepath, "utf-8"));
  } catch {
    return true;
  }
}

/** 正在求值的文件（护栏报错时用它定位）；同一时刻只可能有一个 */
let importingFile: string | null = null;

/** 用户文件里调 `process.exit()` / `process.abort()` 时抛这个 —— 落进 `loadToolFile` 的 catch */
class UserToolExitError extends Error {
  constructor(code?: number) {
    super(
      `process.exit(${code ?? "?"}) was called while evaluating a user tool file` +
        (importingFile === null ? "" : `: ${importingFile}`) +
        " — the call was suppressed to keep the host process alive",
    );
    this.name = "UserToolExitError";
  }
}

/**
 * 装上宿主护栏，交回还原函数。
 * 保存的是当前值而不是模块加载时的值，且由调用方在 `finally` 里还原 —— 不能常驻，否则宿主自己也
 * 永远退不出去。
 */
function installHostGuards(): () => void {
  const realExit = process.exit;
  const realAbort = process.abort;
  const realLog = console.log;
  const realInfo = console.info;
  const realDebug = console.debug;

  process.exit = (code?: number): never => {
    throw new UserToolExitError(code);
  };
  process.abort = (): never => {
    throw new UserToolExitError();
  };
  // 用户脚本的输出一律走 stderr：stdout 属于宿主的界面，不能让扩展写
  const redirected = (...args: unknown[]): void => {
    console.error(...args);
  };
  console.log = redirected;
  console.info = redirected;
  console.debug = redirected;

  return () => {
    process.exit = realExit;
    process.abort = realAbort;
    console.log = realLog;
    console.info = realInfo;
    console.debug = realDebug;
  };
}

/**
 * `import()` 加超时。超时只是「不再等它」：ESM 求值不可取消，那个模块随后仍可能求值完并产生副作用，
 * 所以这里只说超时，不声称已经终止了它。
 */
async function importWithTimeout(url: string, timeoutMs: number): Promise<unknown> {
  if (timeoutMs <= 0) return import(url);

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`import timed out after ${timeoutMs}ms`)), timeoutMs);
  });
  try {
    return await Promise.race([import(url), timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * 把模块交出来的那一份收成 `Tool`。认这几种（旧版 `normalizeToolExport` 的四条 + 一条）：
 *
 * 1. **现成的工具端口**（`name` / `description` / `parameters` / `call`）—— 旧版这里判的是
 *    `instanceof Tool`，而新内核的 `Tool` 是接口、没有类可 `instanceof`，于是按那四格认；
 * 2. `export default { … }` 里包着上面任意一种；
 * 3. `{ function, exec }` 与 `{ function, callback }` → 适配成 `CallbackTool`（旧版同一个类、同一个
 *    回调签名：解析好的参数在前、完整 ctx 在后）；
 * 4. 认不出就记一句、跳过这一个文件。
 *
 * 空导出（`export default {}`）不记也不收：那一份什么都没交，与「这个目录里没有工具」是同一件事，
 * 不是写错了（旧版同一个判断，静默）。
 */
function adaptExport(
  mod: unknown,
  filepath: string,
  options: DiscoverUserToolsOptions,
): Tool | undefined {
  const shell = asRecord(mod);
  const exported = shell.default === undefined ? mod : shell.default;

  if (isToolPort(exported)) return exported;

  const unwrapped = asRecord(exported);
  const target = unwrapped.default === undefined ? exported : unwrapped.default;
  if (isToolPort(target)) return target;

  const targetRecord = asRecord(target);
  if (Object.keys(targetRecord).length === 0) return undefined;

  const define = functionDefineOf(targetRecord.function);
  if (define !== undefined) {
    const exec = targetRecord.exec;
    if (typeof exec === "function") {
      return new CallbackTool({ function: define, callback: exec as UserToolCallback });
    }
    const callback = targetRecord.callback;
    if (typeof callback === "function") {
      return new CallbackTool({ function: define, callback: callback as UserToolCallback });
    }
  }

  options.log.warn(`[usertools] ${filepath} — Unrecognized tool format`);
  return undefined;
}

/**
 * 这一份交出来的东西是不是一把现成的工具：四格齐全才算。
 * 按形状认而不是按类认 —— 新内核的 `Tool` 是接口，`instanceof` 无从判起。
 */
function isToolPort(value: unknown): value is Tool {
  const record = asRecord(value);
  const parameters = record.parameters;
  return (
    typeof record.name === "string" &&
    record.name !== "" &&
    typeof record.description === "string" &&
    typeof parameters === "object" &&
    parameters !== null &&
    !Array.isArray(parameters) &&
    typeof record.call === "function"
  );
}

/**
 * 一份工具声明（`function` 那一格）。旧版只判了「`function` 在、`exec`/`callback` 是函数」；
 * 新内核的端口上 `name` / `description` / `parameters` 三格都是必填的字符串/对象，所以这里多判两格：
 *
 * - `name` 缺失或空串 → 形状不对（名字是装配里的身份，没有名字的工具放不进去）；
 * - `parameters` 不是对象 → 形状不对（模型照它填参数，交一份不是 JSON Schema 的东西过去，它只会乱填）；
 * - `description` 缺失 → 收下，按空串记（旧版就是这样把 `undefined` 原样带下去的，模型那一侧少一句
 *   说明而已，不至于因此丢一把能用的工具）。
 */
function functionDefineOf(value: unknown): AgentNS.FunctionDefine | undefined {
  const record = asRecord(value);
  const name = record.name;
  const parameters = record.parameters;
  if (typeof name !== "string" || name === "") return undefined;
  if (typeof parameters !== "object" || parameters === null || Array.isArray(parameters)) {
    return undefined;
  }

  return {
    name,
    description: typeof record.description === "string" ? record.description : "",
    parameters: parameters as AgentNS.ToolParameters,
  };
}

