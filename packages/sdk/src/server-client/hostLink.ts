import type { HostPaths } from "../host/index.js";
import { localToken } from "../modules/credential/local.js";
import { readHostFile, type HostFileInfo } from "../server/HostFile.js";
import { ensureHost } from "./ensureHost.js";
import {
  connectHost,
  type HostConnection,
  type HostGoneError,
  type HostStream,
  type HostStreamEnd,
} from "./hostClient.js";

interface Dialed {
  readonly connection: HostConnection;
  readonly info: HostFileInfo;
}

export interface HostLink {
  query(path: string, input: unknown): Promise<unknown>;
  mutate(path: string, input: unknown): Promise<unknown>;
  subscribe(
    path: string,
    input: unknown,
    onFrame: (frame: unknown) => void,
    onEnd: (end: HostStreamEnd) => void,
  ): Promise<HostStream>;

  version(): string;

  current(): HostFileInfo | undefined;

  onGone(listener: (cause: HostGoneError) => void): () => void;

  onReconnected(listener: (info: HostFileInfo) => void): () => void;
  close(): Promise<void>;
}

export interface HostLinkOptions {

  readonly log?: (line: string) => void;

  readonly goneAfterMs?: number;

  readonly now?: () => number;
}

export async function linkHost(paths: HostPaths, options?: HostLinkOptions): Promise<HostLink> {

  const log = options?.log ?? ((): void => {});

  const goneAfterMs = options?.goneAfterMs;

  const now = options?.now;
  const first = await dialOnce(paths, log, goneAfterMs, now);
  let current = first.connection;
  let info = first.info;

  let redialing: Promise<void> | undefined;
  let closed = false;

  const goneOnlookers = new Set<(cause: HostGoneError) => void>();

  const swapped = new Set<(info: HostFileInfo) => void>();

  const watch = (connection: HostConnection): (() => void) =>
    connection.onGone((cause: HostGoneError) => {
      if (closed || connection !== current) return;
      log(`host at ${info.url} is gone (${cause.message}), re-reading ${paths.hostFile}`);

      for (const listener of [...goneOnlookers]) listener(cause);
      startRedial();
    });
  let unwatch = watch(current);

  function startRedial(): void {
    if (redialing !== undefined) return;
    redialing = redial()
      .catch((cause: unknown) => {

        log(`re-discovering a host under ${paths.dataRoot} failed: ${describe(cause)}`);
      })
      .finally(() => {
        redialing = undefined;
      });
  }

  async function redial(): Promise<void> {
    const from = current;
    const fromUrl = info.url;
    let next: Dialed;
    try {
      next = await dialOnce(paths, log, goneAfterMs, now);
    } catch (cause) {

      log(
        `cannot find or start a host under ${paths.dataRoot}: ${describe(cause)}; ` +
          `kept the connection to ${fromUrl}, which reconnects on its own if a host listens there again`,
      );
      return;
    }
    if (closed) {

      await next.connection.close();
      return;
    }
    if (!from.gone) {

      log(`${fromUrl} came back while re-discovering, staying on it and dropping ${next.info.url}`);

      info = refreshed(paths, fromUrl, info, log);
      for (const listener of [...swapped]) listener(info);
      await next.connection.close();
      return;
    }
    unwatch();
    current = next.connection;
    info = next.info;
    unwatch = watch(current);
    log(
      `reconnected to ${info.url} (host pid ${info.pid}, version ${info.version}); ` +
        `sessions of the old host need a session/resume to attach here`,
    );

    for (const listener of [...swapped]) listener(info);

    await from.close();
  }

  async function usable(): Promise<HostConnection> {
    const closedError = (): Error =>
      new Error(`连不到数据根「${paths.dataRoot}」上的宿主：这条链已经关了`);
    if (closed) throw closedError();
    if (redialing !== undefined) await redialing;
    if (closed) throw closedError();
    return current;
  }

  log(
    `connected to ${info.url} (host pid ${info.pid}, version ${info.version}, data root: ${paths.dataRoot})`,
  );

  return {
    async query(path, input) {
      return (await usable()).query(path, input);
    },
    async mutate(path, input) {
      return (await usable()).mutate(path, input);
    },
    async subscribe(path, input, onFrame, onEnd) {
      return (await usable()).subscribe(path, input, onFrame, onEnd);
    },
    version: () => info.version,

    current() {
      if (closed) return undefined;

      if (current.gone) return undefined;
      return recordedAt(paths, info.url) ?? info;
    },

    onGone(listener) {
      goneOnlookers.add(listener);
      return () => {
        goneOnlookers.delete(listener);
      };
    },

    onReconnected(listener) {
      swapped.add(listener);
      return () => {
        swapped.delete(listener);
      };
    },

    async close() {
      if (closed) return;
      closed = true;
      unwatch();

      goneOnlookers.clear();
      swapped.clear();
      await current.close();

    },
  };
}

async function dialOnce(
  paths: HostPaths,
  log: (line: string) => void,
  goneAfterMs: number | undefined,
  now: (() => number) | undefined,
): Promise<Dialed> {
  const at = await ensureHost(paths, { log });
  try {
    const token = localTokenOf(paths);
    try {
      return {
        connection: await connectHost(at.info.url, { goneAfterMs, now, token }),
        info: at.info,
      };
    } catch (cause) {
      log(
        `${at.info.url} did not take a connection (${describe(cause)}), re-reading ${paths.hostFile}`,
      );
    }
  } finally {
    at.spawned?.unref();
  }

  const again = await ensureHost(paths, { log });
  try {
    const token = localTokenOf(paths);
    return {
      connection: await connectHost(again.info.url, { goneAfterMs, now, token }),
      info: again.info,
    };
  } finally {
    again.spawned?.unref();
  }
}

function localTokenOf(paths: HostPaths): string {
  const token = localToken(paths.tokenFile);
  if (token === "") {
    throw new Error(`Cannot present the host token: "${paths.tokenFile}" holds none`);
  }
  return token;
}

function recordedAt(paths: HostPaths, url: string): HostFileInfo | undefined {
  const found = readHostFile(paths.hostFile);
  return found?.url === url ? found : undefined;
}

function refreshed(
  paths: HostPaths,
  url: string,
  held: HostFileInfo,
  log: (line: string) => void,
): HostFileInfo {
  try {
    return recordedAt(paths, url) ?? held;
  } catch (cause) {
    log(
      `reading ${paths.hostFile} failed: ${describe(cause)}; keeping the record of ${url} we already ` +
        `had (pid ${String(held.pid)})`,
    );
    return held;
  }
}

function describe(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
