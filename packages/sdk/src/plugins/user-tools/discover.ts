import { AsyncLocalStorage } from "node:async_hooks";
import { readdir, readFile } from "node:fs/promises";
import type { Translator } from "../../app/translator/index.js";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { type AgentNS, CallbackTool, type Tool, type ToolCallContext } from "@ai-zen/agents-core";

import { asRecord, describe } from "../../app/document.js";
import type { Clock, Log } from "../../app/ports.js";

const DEFAULT_IMPORT_TIMEOUT_MS = 5000;

export interface DiscoverUserToolsOptions {
  readonly clock: Clock;

  readonly log: Log;

  readonly translator: Translator;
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
          options.translator(
            '[usertools] {path} — tool name "{name}" is already exported by {taken}; skipped',
            {
              path,
              name: tool.name,
              taken,
            },
          ),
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
        options.translator('[usertools] could not read the tools directory "{dir}": {why}', {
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
  try {
    const url = `${pathToFileURL(filepath).href}?t=${options.clock.now()}`;
    const mod = await importingFile.run(filepath, () =>
      importWithTimeout(url, DEFAULT_IMPORT_TIMEOUT_MS, options.translator),
    );
    return adaptExport(mod, filepath, options);
  } catch (cause) {
    options.log.warn(
      options.translator("[usertools] {path} — failed to load — {why}", {
        path: filepath,
        why:
          cause instanceof UserToolExitError
            ? userToolExitMessage(cause, options.translator)
            : describe(cause),
      }),
    );
    return undefined;
  } finally {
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

class UserToolExitError extends Error {
  constructor(
    readonly code: number | undefined,
    readonly file: string | undefined,
  ) {
    super(
      `Evaluating the user tool file called process.exit(${code ?? "?"})` +
        (file === undefined ? "" : ` in ${file}`) +
        ": the call was intercepted so the host process would not exit",
    );
    this.name = "UserToolExitError";
  }
}

function userToolExitMessage(error: UserToolExitError, t: Translator): string {
  return error.file === undefined
    ? t(
        "Evaluating the user tool file called process.exit({code}): the call was intercepted so the host process would not exit",
        { code: error.code ?? "?" },
      )
    : t(
        "Evaluating the user tool file called process.exit({code}) in {file}: the call was intercepted so the host process would not exit",
        { code: error.code ?? "?", file: error.file },
      );
}

const importingFile = new AsyncLocalStorage<string>();

interface HostGuards {
  readonly exit: typeof process.exit;
  readonly abort: typeof process.abort;
  readonly log: typeof console.log;
  readonly info: typeof console.info;
  readonly debug: typeof console.debug;
}

let guardCount = 0;
let savedGuards: HostGuards | undefined;

function installHostGuards(): () => void {
  savedGuards ??= {
    exit: process.exit,
    abort: process.abort,
    log: console.log,
    info: console.info,
    debug: console.debug,
  };
  guardCount += 1;

  process.exit = (code?: number): never => {
    throw new UserToolExitError(code, importingFile.getStore());
  };
  process.abort = (): never => {
    throw new UserToolExitError(undefined, importingFile.getStore());
  };

  const redirected = (...args: unknown[]): void => {
    console.error(...args);
  };
  console.log = redirected;
  console.info = redirected;
  console.debug = redirected;

  let restored = false;
  return () => {
    if (restored) return;
    restored = true;
    guardCount -= 1;
    if (guardCount > 0) return;
    const saved = savedGuards!;
    savedGuards = undefined;
    process.exit = saved.exit;
    process.abort = saved.abort;
    console.log = saved.log;
    console.info = saved.info;
    console.debug = saved.debug;
  };
}

async function importWithTimeout(url: string, timeoutMs: number, t: Translator): Promise<unknown> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () =>
        reject(
          new Error(
            t("Importing the user tool module timed out after {timeoutMs}ms", { timeoutMs }),
          ),
        ),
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

  options.log.warn(
    options.translator("[usertools] {path} — Unrecognized tool format", { path: filepath }),
  );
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
