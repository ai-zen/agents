import { pathsFor, type App, type Paths, type RelayDial, type Versions } from "@ai-zen/agents-sdk";
import { waitForSignal, writeStderr } from "@ai-zen/agents-relay";
import { hostVersion, hostVersions } from "../version.js";
import { relayDialOf, type RelayTarget } from "../relay/dial.js";
import { startRelayLink } from "../relay/RelayLink.js";
import { ensureLocalHost } from "./local.js";
import type { ServeOptions } from "./options.js";

export interface HostCliDeps {
  readonly assemble: (at: AssembleAt) => AssembledApp | Promise<AssembledApp>;
}

export interface AssembleAt {
  readonly paths: Paths;
  readonly versions: Versions;
  readonly log: (line: string) => void;

  readonly launcher: boolean;

  readonly host: string;

  readonly port: number;

  readonly relay: RelayDial | undefined;

  readonly requestExit: (code: number) => void;

  readonly requestShutdown: () => void;
}

export interface AssembledApp {
  readonly app: App;
}

interface Lifetime {
  attach(app: App): void;
  stop(): Promise<void>;
  requestShutdown(): void;
  requestExit(code: number): void;
}

function lifetimeOf(): Lifetime {
  let target: App | undefined;
  let closing: Promise<void> | undefined;

  const stop = (): Promise<void> =>
    (closing ??= (async () => {
      if (target === undefined) throw new Error("Cannot stop: nothing has been assembled yet");
      await target.stop();
    })());

  const exitAfterStop = (code: number, failureCode: number, what: string): void => {
    setImmediate(() => {
      void stop().then(
        () => process.exit(code),
        (error: unknown) => {
          writeStderr(
            `${what} did not complete: ${error instanceof Error ? error.message : String(error)}`,
          );
          process.exit(failureCode);
        },
      );
    });
  };

  return {
    attach: (app) => {
      target = app;
    },
    stop,
    requestShutdown: () => exitAfterStop(0, 1, "Shutdown"),
    requestExit: (code) => exitAfterStop(code, code, "Upgrade shutdown"),
  };
}

export async function runApp(options: ServeOptions, deps: HostCliDeps): Promise<number> {
  const paths = pathsFor(options.dataRoot);

  const relay = relayDialOf(options, paths);

  const lifetime = lifetimeOf();
  const { app } = await deps.assemble({
    paths,
    versions: hostVersions(),
    log: writeStderr,
    launcher: options.launcher,
    host: options.host,
    port: options.port,
    relay: relay === undefined ? undefined : relayLinkOf(relay),
    requestExit: lifetime.requestExit,
    requestShutdown: lifetime.requestShutdown,
  });
  lifetime.attach(app);
  try {
    await app.start();
    await waitForSignal();
  } finally {
    await lifetime.stop();
  }
  return 0;
}

function validateRelayOptions(options: ServeOptions): void {
  relayDialOf(options, pathsFor(options.dataRoot));
}

export async function serve(options: ServeOptions): Promise<number> {
  validateRelayOptions(options);
  const ensured = await ensureLocalHost(options.dataRoot, appFlagsOf(options));
  if (ensured.spawned !== undefined) {
    writeStderr(
      `serving at ${ensured.info.url} (pid ${ensured.info.pid}, data root ${options.dataRoot})`,
    );
    writeStderr(`logs: ${ensured.logFile}`);
    return 0;
  }
  writeStderr(
    `already serving at ${ensured.info.url} (pid ${ensured.info.pid}, data root: ${options.dataRoot}): nothing to do`,
  );
  return 0;
}

function appFlagsOf(options: ServeOptions): string[] {
  const flags = ["--port", String(options.port)];
  if (options.hostAsked) flags.push("--host", options.host);
  if (options.launcher) flags.push("--launcher");
  if (options.relay !== undefined) flags.push("--relay", options.relay);
  if (options.relayId !== undefined) flags.push("--relay-id", options.relayId);
  if (options.relayKey !== undefined) flags.push("--relay-key", options.relayKey);
  return flags;
}

function relayLinkOf(relay: RelayTarget): RelayDial {
  return (accept, log) =>
    startRelayLink({
      url: relay.url,
      hostId: relay.hostId,
      hostKey: relay.hostKey,
      hostVersion: hostVersion(),
      accept,
      log,
    });
}
