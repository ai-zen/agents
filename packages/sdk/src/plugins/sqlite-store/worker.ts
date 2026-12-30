import { parentPort } from "node:worker_threads";

import { SqliteCore } from "./SqliteCore.js";
import type { OpenArgs, WireError, WorkerRequest, WorkerResponse } from "./protocol.js";

const ERROR_EXTRA_KEYS = [
  "code",
  "category",
  "details",
  "issues",
  "errno",
  "errcode",
  "errstr",
] as const;

function serializeError(cause: unknown): WireError {
  if (!(cause instanceof Error)) return { name: "Error", message: String(cause) };
  const error: Record<string, unknown> = {
    name: cause.name,
    message: cause.message,
  };
  if (cause.stack !== undefined) error.stack = cause.stack;
  const record = cause as unknown as Record<string, unknown>;
  for (const key of ERROR_EXTRA_KEYS) {
    if (!(key in record)) continue;
    const value = record[key];
    if (typeof value === "function" || typeof value === "symbol") continue;
    error[key] = value;
  }
  return error as unknown as WireError;
}

function fill(template: string, params?: Record<string, string | number>): string {
  if (params === undefined) return template;
  return template.replace(/\{(\w+)\}/g, (placeholder, name: string) =>
    name in params ? String(params[name]) : placeholder,
  );
}

function translatorFor(
  translations: Readonly<Record<string, string>>,
): (text: string, params?: Record<string, string | number>) => string {
  return (text, params) => fill(translations[text] ?? text, params);
}

let core: SqliteCore | undefined;

function dispatch(method: string, args: readonly unknown[]): unknown {
  if (method === "open") {
    if (core !== undefined) throw new Error("store is already open");
    const input = args[0] as OpenArgs;
    const warnings: string[] = [];
    const log = {
      info: (line: string) => warnings.push(line),
      warn: (line: string) => warnings.push(line),
      error: (line: string) => warnings.push(line),
    };
    const opened = new SqliteCore(input.file, log, translatorFor(input.translations));
    core = opened;
    return { archivedDatabase: opened.archivedDatabase, warnings };
  }

  const opened = core;
  if (opened === undefined) throw new Error(`store is not open (method "${method}")`);

  if (method === "close") {
    opened.close();
    core = undefined;
    return undefined;
  }
  if (method === "batch.begin") {
    opened.beginBatch();
    return undefined;
  }
  if (method === "batch.commit") {
    opened.commitBatch();
    return undefined;
  }
  if (method === "batch.rollback") {
    opened.rollbackBatch();
    return undefined;
  }

  const dot = method.indexOf(".");
  if (dot <= 0) throw new Error(`unknown store method "${method}"`);
  const table = method.slice(0, dot);
  const name = method.slice(dot + 1);
  const group = (opened as unknown as Record<string, unknown>)[table];
  if (group === undefined || group === null) throw new Error(`unknown store table "${table}"`);
  const fn = (group as Record<string, unknown>)[name];
  if (typeof fn !== "function") throw new Error(`unknown store method "${method}"`);
  return (fn as (...values: unknown[]) => unknown).apply(group, args as unknown[]);
}

const port = parentPort;
if (port === null) throw new Error("worker must run inside a worker thread");

port.on("message", (request: WorkerRequest) => {
  let response: WorkerResponse;
  try {
    const value = dispatch(request.method, request.args);
    response = { id: request.id, ok: true, value };
  } catch (cause) {
    response = { id: request.id, ok: false, error: serializeError(cause) };
  }
  port.postMessage(response);
});
