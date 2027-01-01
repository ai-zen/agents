import { AsyncLocalStorage } from "node:async_hooks";
import { Worker } from "node:worker_threads";

import { HostError, type HostErrorCode } from "../../app/errors.js";
import { logIfSlow, stderrLog, type Log } from "../../app/ports.js";
import { passThrough, type Translator } from "../../app/translator/index.js";
import type { ArchivedDatabase } from "../../store/archived.js";
import type {
  AssetsStore,
  CredentialsStore,
  SessionInboxStore,
  SessionMessagesStore,
  NoticesStore,
  SchedulesStore,
  SearchStore,
  SessionsStore,
  SessionToolsStore,
  Store,
  WorkspacesStore,
} from "../../store/Store.js";
import { OPEN_MESSAGE_TEXTS } from "./openMessages.js";
import {
  ERROR_EXTRA_KEYS,
  type OpenArgs,
  type OpenValue,
  type WireError,
  type WorkerRequest,
  type WorkerResponse,
} from "./protocol.js";

// 测试（vitest）直接跑 TypeScript 源码，旁边没有编译好的 worker.js：起一个很小
// 的引导脚本，用 Node 自带的类型剥离 + 解析钩子把 worker.ts 的 .js 导入指到 .ts。
const SOURCE_WORKER_BOOTSTRAP = `
const { registerHooks, stripTypeScriptTypes } = require("node:module");
const { readFileSync, existsSync } = require("node:fs");
const { fileURLToPath } = require("node:url");
const { workerData } = require("node:worker_threads");
registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (cause) {
      if (specifier.endsWith(".js") && context.parentURL && context.parentURL.startsWith("file:")) {
        try {
          const url = new URL(specifier.slice(0, -3) + ".ts", context.parentURL);
          if (existsSync(fileURLToPath(url))) return { url: url.href, shortCircuit: true };
        } catch {}
      }
      throw cause;
    }
  },
  load(url, context, nextLoad) {
    if (url.endsWith(".ts")) {
      const source = readFileSync(fileURLToPath(url), "utf8");
      return { format: "module", source: stripTypeScriptTypes(source), shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});
import(workerData.entry).catch((error) => {
  process.nextTick(() => {
    throw error;
  });
});
`;

function spawnWorker(): Worker {
  const here = import.meta.url;
  if (new URL(here).pathname.endsWith(".ts")) {
    const entry = new URL("./worker.ts", here).href;
    return new Worker(SOURCE_WORKER_BOOTSTRAP, {
      eval: true,
      workerData: { entry },
      execArgv: ["--no-warnings"],
    });
  }
  return new Worker(new URL("./worker.js", here));
}

function reviveError(wire: WireError): Error {
  let error: Error;
  if (wire.name === "HostError" && typeof wire.code === "string") {
    error = new HostError(wire.code as HostErrorCode, wire.message, wire.details);
  } else {
    error = new Error(wire.message);
    error.name = wire.name;
  }
  if (typeof wire.stack === "string") error.stack = wire.stack;
  const record = error as unknown as Record<string, unknown>;
  for (const key of ERROR_EXTRA_KEYS) {
    if (key === "code" || key === "category") continue;
    if (key in wire) record[key] = (wire as unknown as Record<string, unknown>)[key];
  }
  if (typeof wire.category === "string") record.category = wire.category;
  return error;
}

interface PendingRequest {
  resolve(value: unknown): void;
  reject(cause: unknown): void;
}

export class SqliteStore implements Store {
  static async open(
    file: string,
    log: Log = stderrLog,
    t: Translator = passThrough,
  ): Promise<SqliteStore> {
    const worker = spawnWorker();
    const store = new SqliteStore(worker, log, t);
    try {
      const translations: Record<string, string> = {};
      for (const text of OPEN_MESSAGE_TEXTS) translations[text] = t(text);
      const input: OpenArgs = { file, translations };
      const result = (await store.request("open", [input])) as OpenValue;
      store.archivedDatabase = result.archivedDatabase;
      for (const line of result.warnings) log.warn(line);
      return store;
    } catch (cause) {
      store.closed = true;
      await worker.terminate().catch(() => undefined);
      throw cause;
    }
  }

  archivedDatabase: ArchivedDatabase | undefined;

  private readonly pending = new Map<number, PendingRequest>();
  private readonly batchContext = new AsyncLocalStorage<true>();
  private nextId = 1;
  private queue: Promise<void> = Promise.resolve();
  private closed = false;
  private closePromise: Promise<void> | undefined;

  private constructor(
    private readonly worker: Worker,
    private readonly log: Log,
    private readonly t: Translator,
  ) {
    worker.on("message", (message: WorkerResponse) => this.onMessage(message));
    worker.on("error", (cause: Error) => this.failPending(cause));
    worker.on("exit", (code: number) => {
      if (!this.closed && code !== 0) {
        this.failPending(new Error(`store worker exited with code ${code}`));
      }
    });
  }

  private onMessage(message: WorkerResponse): void {
    const pending = this.pending.get(message.id);
    if (pending === undefined) return;
    this.pending.delete(message.id);
    if (message.ok) pending.resolve(message.value);
    else pending.reject(reviveError(message.error));
  }

  private failPending(cause: unknown): void {
    const pending = [...this.pending.values()];
    this.pending.clear();
    for (const one of pending) one.reject(cause);
  }

  private async request(method: string, args: readonly unknown[]): Promise<unknown> {
    if (this.closed) throw new Error("the store is closed");
    const startedAt = Date.now();
    try {
      return await new Promise((resolve, reject) => {
        const id = this.nextId;
        this.nextId += 1;
        this.pending.set(id, { resolve, reject });
        const message: WorkerRequest = { id, method, args };
        try {
          this.worker.postMessage(message);
        } catch (cause) {
          this.pending.delete(id);
          reject(cause);
        }
      });
    } finally {
      const took = Date.now() - startedAt;
      logIfSlow(this.log, took, () =>
        this.t("存储操作「{method}」耗时 {ms} ms", { method, ms: took }),
      );
    }
  }

  private serialize<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async invoke<T>(method: string, args: readonly unknown[]): Promise<T> {
    if (this.closed) throw new Error("the store is closed");
    if (this.batchContext.getStore() === true) {
      return (await this.request(method, args)) as T;
    }
    return await this.serialize(async () => (await this.request(method, args)) as T);
  }

  private storeOf<T extends object>(group: string, methods: readonly (keyof T & string)[]): T {
    const store: Record<string, (...args: unknown[]) => Promise<unknown>> = {};
    for (const method of methods) {
      store[method] = async (...args: unknown[]) => await this.invoke(`${group}.${method}`, args);
    }
    return store as T;
  }

  readonly workspaces: WorkspacesStore = this.storeOf("workspaces", [
    "get",
    "byCwd",
    "put",
    "list",
    "delete",
  ]);

  readonly sessions: SessionsStore = this.storeOf("sessions", [
    "get",
    "put",
    "list",
    "listByWorkspace",
    "delete",
  ]);

  readonly sessionTools: SessionToolsStore = this.storeOf("sessionTools", ["get", "put", "delete"]);

  readonly sessionMessages: SessionMessagesStore = this.storeOf("sessionMessages", [
    "upsert",
    "get",
    "listBySession",
    "window",
    "insertAfter",
    "reassign",
    "byKey",
    "delete",
    "deleteBySession",
  ]);

  readonly sessionInbox: SessionInboxStore = this.storeOf("sessionInbox", [
    "insert",
    "listBySession",
    "delete",
    "clear",
  ]);

  readonly notices: NoticesStore = this.storeOf("notices", [
    "put",
    "get",
    "list",
    "listBySession",
    "delete",
    "clear",
    "clearBySession",
  ]);

  readonly schedules: SchedulesStore = this.storeOf("schedules", ["get", "put", "list", "delete"]);

  readonly assets: AssetsStore = this.storeOf("assets", [
    "get",
    "put",
    "delete",
    "list",
    "putFile",
    "fileIdOf",
  ]);

  readonly credentials: CredentialsStore = this.storeOf("credentials", [
    "put",
    "get",
    "byDigest",
    "list",
  ]);

  readonly search: SearchStore = this.storeOf("search", ["messages", "sessions"]);

  async batch<T>(work: () => Promise<T>): Promise<T> {
    if (this.batchContext.getStore() === true) {
      throw new Error(
        "batch does not nest: an inner rollback would also undo the outer transaction",
      );
    }
    return await this.serialize(async () => {
      await this.request("batch.begin", []);
      let result: T;
      try {
        result = await this.batchContext.run(true, async () => await work());
      } catch (cause) {
        try {
          await this.request("batch.rollback", []);
        } catch {
          // 保留业务错误：回滚失败不覆盖它
        }
        throw cause;
      }
      await this.request("batch.commit", []);
      return result;
    });
  }

  async close(): Promise<void> {
    if (this.closePromise !== undefined) return await this.closePromise;
    this.closePromise = (async () => {
      try {
        await this.serialize(async () => {
          if (!this.closed) await this.request("close", []);
        });
      } finally {
        this.closed = true;
        await this.worker.terminate().catch(() => undefined);
      }
    })();
    return await this.closePromise;
  }
}
