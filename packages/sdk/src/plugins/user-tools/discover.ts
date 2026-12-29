import { readdir, readFile } from "node:fs/promises";
import { passThrough, type Translator } from "../../app/translator/index.js";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { type AgentNS, CallbackTool, type Tool, type ToolCallContext } from "@ai-zen/agents-core";

import { asRecord, describe } from "../../app/document.js";
import type { Clock, Log } from "../../app/ports.js";

const DEFAULT_IMPORT_TIMEOUT_MS = 5000;

function say(options: DiscoverUserToolsOptions): Translator {
  return options.translator ?? passThrough;
}

export interface DiscoverUserToolsOptions {
  readonly clock: Clock;

  readonly log: Log;

  readonly translator?: Translator;

  readonly importTimeoutMs?: number;
}

export interface UserToolFile {
  readonly name: string;

  readonly path: string;

  readonly tool: Tool;
}

type UserToolCallback = (args: unknown, ctx: ToolCallContext) => unknown;

export async function discoverUserTools(
  dirs: readonly string[],
  options: DiscoverUserToolsOptions,
): Promise<UserToolFile[]> {
  const seenFiles = new Set<string>();

  const byToolName = new Map<string, string>();
  const items: UserToolFile[] = [];

  for (const dir of dirs) {
    for (const { name, ext } of await toolFilesIn(dir, options)) {
      if (seenFiles.has(name)) continue;
      seenFiles.add(name);

      const path = join(dir, name + ext);
      const tool = await loadToolFile(path, options);
      if (tool === undefined) continue;

      const taken = byToolName.get(tool.name);
      if (taken !== undefined) {
        options.log.warn(
          say(options)("[usertools] {path} — 工具名「{name}」已由 {taken} 导出；已跳过", {
            path,
            name: tool.name,
            taken,
          }),
        );
        continue;
      }
      byToolName.set(tool.name, path);
      items.push({ name, path, tool });
    }
  }

  return items;
}

async function toolFilesIn(
  dir: string,
  options: DiscoverUserToolsOptions,
): Promise<{ name: string; ext: ".js" | ".mjs" }[]> {
  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException | undefined)?.code !== "ENOENT") {
      options.log.warn(
        say(options)("[usertools] 无法读取工具目录「{dir}」：{why}", {
          dir,
          why: describe(cause),
        }),
      );
    }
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
    const url = `${pathToFileURL(filepath).href}?t=${options.clock.now()}`;
    const mod = await importWithTimeout(
      url,
      options.importTimeoutMs ?? DEFAULT_IMPORT_TIMEOUT_MS,
      say(options),
    );
    return adaptExport(mod, filepath, options);
  } catch (cause) {
    options.log.warn(
      say(options)("[usertools] {path} — 加载失败 — {why}", {
        path: filepath,
        why: describe(cause),
      }),
    );
    return undefined;
  } finally {
    importingFile = outerImporting;
    restore();
  }
}

const TOOL_MODULE_HINT = /\bexport\b/;

async function mayExportTool(filepath: string): Promise<boolean> {
  try {
    return TOOL_MODULE_HINT.test(await readFile(filepath, "utf-8"));
  } catch {
    return true;
  }
}

let importingFile: string | null = null;

class UserToolExitError extends Error {
  constructor(code?: number) {
    super(
      `评估用户工具文件时调用了 process.exit(${code ?? "?"})` +
        (importingFile === null ? "" : `：${importingFile}`) +
        " —— 该调用已被拦截，以免宿主进程退出",
    );
    this.name = "UserToolExitError";
  }
}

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

async function importWithTimeout(url: string, timeoutMs: number, t: Translator): Promise<unknown> {
  if (timeoutMs <= 0) return import(url);

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error(t("导入用户工具模块超时：{timeoutMs}ms", { timeoutMs }))),
      timeoutMs,
    );
  });
  try {
    return await Promise.race([import(url), timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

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

  options.log.warn(say(options)("[usertools] {path} — 无法识别的工具导出形式", { path: filepath }));
  return undefined;
}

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
