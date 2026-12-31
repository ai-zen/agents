import { AsyncLocalStorage } from "node:async_hooks";
import { Worker } from "node:worker_threads";

import { HostError, type HostErrorCode } from "../../app/errors.js";
import { stderrLog, type Log } from "../../app/ports.js";
import { passThrough, type Translator } from "../../app/translator/index.js";
import type { ArchivedDatabase } from "../../store/archived.js";
import type {
  AssetsStore,
  CredentialsStore,
  MessageRow,
  SessionInboxStore,
  SessionMessagesStore,
  NoticesStore,
  SchedulesStore,
  SearchStore,
  SessionsStore,
  SessionToolsStore,
  Store,
  WorkspacesStore,
  InboxEntry,
} from "../../store/Store.js";
import { OPEN_MESSAGE_TEXTS } from "./openMessages.js";
import type { OpenArgs, OpenValue, WireError, WorkerRequest, WorkerResponse } from "./protocol.js";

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
  for (const key of ["details", "issues", "errno", "errcode", "errstr"]) {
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
      if (took >= 1_000) {
        this.log.info(this.t("存储操作「{method}」耗时 {ms} ms", { method, ms: took }));
      }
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

  readonly workspaces: WorkspacesStore = {
    get: async (id) => await this.invoke("workspaces.get", [id]),
    byCwd: async (cwd) => await this.invoke("workspaces.byCwd", [cwd]),
    put: async (row) => await this.invoke("workspaces.put", [row]),
    list: async () => await this.invoke("workspaces.list", []),
    delete: async (id) => await this.invoke("workspaces.delete", [id]),
  };

  readonly sessions: SessionsStore = {
    get: async (id) => await this.invoke("sessions.get", [id]),
    put: async (row) => await this.invoke("sessions.put", [row]),
    list: async () => await this.invoke("sessions.list", []),
    listByWorkspace: async (workspace_id) =>
      await this.invoke("sessions.listByWorkspace", [workspace_id]),
    delete: async (id) => await this.invoke("sessions.delete", [id]),
  };

  readonly sessionTools: SessionToolsStore = {
    get: async (session_id) => await this.invoke("sessionTools.get", [session_id]),
    put: async (session_id, tools) => await this.invoke("sessionTools.put", [session_id, tools]),
    delete: async (session_id) => await this.invoke("sessionTools.delete", [session_id]),
  };

  readonly sessionMessages: SessionMessagesStore = {
    upsert: async (session_id, message) =>
      await this.invoke("sessionMessages.upsert", [session_id, message]),
    get: async (id) => await this.invoke("sessionMessages.get", [id]),
    listBySession: async (session_id, options) =>
      await this.invoke("sessionMessages.listBySession", [session_id, options]),
    window: async (session_id, message_id, options) =>
      await this.invoke("sessionMessages.window", [session_id, message_id, options]),
    insertAfter: async (session_id, afterId, messages) =>
      await this.invoke("sessionMessages.insertAfter", [session_id, afterId, messages]),
    reassign: async (from_session_id, to_session_id, options) =>
      await this.invoke("sessionMessages.reassign", [from_session_id, to_session_id, options]),
    byKey: async (session_id, key) => await this.invoke("sessionMessages.byKey", [session_id, key]),
    delete: async (id) => await this.invoke("sessionMessages.delete", [id]),
    deleteBySession: async (session_id) =>
      await this.invoke("sessionMessages.deleteBySession", [session_id]),
  };

  readonly sessionInbox: SessionInboxStore = {
    insert: async (session_id, entry) =>
      await this.invoke("sessionInbox.insert", [session_id, entry]),
    listBySession: async (session_id) =>
      await this.invoke("sessionInbox.listBySession", [session_id]),
    delete: async (id) => await this.invoke("sessionInbox.delete", [id]),
    clear: async (session_id) => await this.invoke("sessionInbox.clear", [session_id]),
  };

  readonly notices: NoticesStore = {
    put: async (row) => await this.invoke("notices.put", [row]),
    get: async (id) => await this.invoke("notices.get", [id]),
    list: async () => await this.invoke("notices.list", []),
    listBySession: async (session_id) => await this.invoke("notices.listBySession", [session_id]),
    delete: async (id) => await this.invoke("notices.delete", [id]),
    clear: async () => await this.invoke("notices.clear", []),
    clearBySession: async (session_id) => await this.invoke("notices.clearBySession", [session_id]),
  };

  readonly schedules: SchedulesStore = {
    get: async (id) => await this.invoke("schedules.get", [id]),
    put: async (row) => await this.invoke("schedules.put", [row]),
    list: async () => await this.invoke("schedules.list", []),
    delete: async (id) => await this.invoke("schedules.delete", [id]),
  };

  readonly assets: AssetsStore = {
    get: async (id) => await this.invoke("assets.get", [id]),
    put: async (row) => await this.invoke("assets.put", [row]),
    delete: async (id) => await this.invoke("assets.delete", [id]),
    list: async () => await this.invoke("assets.list", []),
    putFile: async (asset_id, endpoint_id, fileId) =>
      await this.invoke("assets.putFile", [asset_id, endpoint_id, fileId]),
    fileIdOf: async (asset_id, endpoint_id) =>
      await this.invoke("assets.fileIdOf", [asset_id, endpoint_id]),
  };

  readonly credentials: CredentialsStore = {
    put: async (row) => await this.invoke("credentials.put", [row]),
    get: async (id) => await this.invoke("credentials.get", [id]),
    byDigest: async (digest) => await this.invoke("credentials.byDigest", [digest]),
    list: async () => await this.invoke("credentials.list", []),
  };

  readonly search: SearchStore = {
    messages: async (keyword, within, limit) =>
      await this.invoke("search.messages", [keyword, within, limit]),
    sessions: async (keyword, workspace_id, limit) =>
      await this.invoke("search.sessions", [keyword, workspace_id, limit]),
  };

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
