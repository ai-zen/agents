import { sendToSession } from "./send/send.js";
import { pipeAcp } from "./acp/pipe.js";
import {
  Credentials,
  LOOPBACK_ADDRESS,
  SqliteStore,
  coreIds,
  pathsFor,
  resolveDataRoot,
  systemClock,
  translatorFor,
  type App,
  type CredentialRow,
  type Paths,
  type RelayDial,
  type Versions,
} from "@ai-zen/agents-sdk";
import { hostVersion, hostVersions } from "./version.js";
import {
  connectHost,
  ensureHost,
  localHostOf,
  runningHost,
  type HostAt,
  type LocalHostLookup,
} from "@ai-zen/agents-sdk/server-client";
import { relayDialOf, type RelayTarget } from "./relay/dial.js";
import { startRelayLink } from "./relay/RelayLink.js";
import { UsageError } from "./usage.js";

const PUBLIC = "0.0.0.0";

const DEFAULT_PORT = 8790;

const SPAWN_FLAGS: readonly string[] = ["--port", "0"];

async function ensureLocalHost(dataRoot: string, flags: readonly string[]): Promise<HostAt> {
  const entry = process.argv[1];
  if (entry === undefined) {
    throw new Error("Cannot start the app: this process has no argv[1] to run again");
  }
  const at = await ensureHost(pathsFor(dataRoot), {
    entry,
    flags,
    t: translatorFor("en"),
  });
  at.spawned?.unref();
  return at;
}

const USAGE = `usage: agents-host <command> [options]

commands:
  serve      make sure the app of this data root is running
  stop       shut the app of this data root down
  send       deliver one message to a session of the app of this data root
  acp        speak ACP on stdio, on the app of this data root
  token      manage access tokens
  version    print the host version
  --help     print this message

options of serve:
  --ai-zen-dir <path>  data root; defaults to AI_ZEN_DIR, then ~/.ai-zen
  --port <number>      listen port; 0 picks a free one; defaults to ${DEFAULT_PORT}
  --host <address>     listen address; defaults to ${LOOPBACK_ADDRESS}
  --public             listen on every interface (${PUBLIC}); plain WebSocket only, no TLS
  --launcher           the machine has a launcher that reinstalls and restarts this host after an upgrade
  --relay <url>        dial this relay and register under the relay id; wss:// (ws:// only to loopback)
  --relay-id <id>      relay id to register under; defaults to <ai-zen-dir>/v2/run/relay-id, minted once
  --relay-key <key>    pre-shared relay key; defaults to reading <ai-zen-dir>/v2/run/relay.key
  --help               print this message

options of stop:
  --ai-zen-dir <path>  data root; defaults to AI_ZEN_DIR, then ~/.ai-zen
  --help               print this message

options of send:
  --session <id|name>      the session to deliver to; its id, or its name when exactly one session has it
  --priority <high|low>    delivery priority; defaults to high
  --source <label>         where the message comes from; without it the message reads as the user's own
  --idempotency-key <key>  re-sending with the same key and the same body adds no second message
  --ai-zen-dir <path>      data root; defaults to AI_ZEN_DIR, then ~/.ai-zen
  --help                   print this message

  everything after -- is the message body, joined into one message by single spaces

options of acp:
  --ai-zen-dir <path>  data root; defaults to AI_ZEN_DIR, then ~/.ai-zen
  --help               print this message

commands of token:
  create --note <note>  mint a credential; the token is printed once and only its SHA-256 is kept
  list                  print the credentials of this data root, with their state
  revoke <id>           revoke one; a second revoke says that it already was

options of token:
  --ai-zen-dir <path>  data root; defaults to AI_ZEN_DIR, then ~/.ai-zen
`;

function writeStderr(line: string): void {
  process.stderr.write(`${line}\n`);
}

function splitCommand(argv: readonly string[]): { command: string; options: readonly string[] } {
  const first = argv[0];
  if (first === undefined || first.startsWith("-")) return { command: "serve", options: argv };
  return { command: first, options: argv.slice(1) };
}

interface ServeOptions {
  readonly dataRoot: string;
  readonly host: string;
  readonly port: number;
  readonly launcher: boolean;

  readonly relay: string | undefined;
  readonly relayId: string | undefined;
  readonly relayKey: string | undefined;

  readonly hostAsked: boolean;
}

function parseOptions(options: readonly string[], acceptListen: boolean): ServeOptions {
  let dataRoot = resolveDataRoot();
  let host = LOOPBACK_ADDRESS;
  let port = DEFAULT_PORT;
  let publicAsked = false;
  let hostAsked = false;
  let launcher = false;
  let relay: string | undefined;
  let relayId: string | undefined;
  let relayKey: string | undefined;
  for (let at = 0; at < options.length; at += 1) {
    const flag = options[at];
    const value = options[at + 1];
    if (flag === "--ai-zen-dir") {
      if (value === undefined) throw new UsageError("Cannot read --ai-zen-dir: no path follows");
      dataRoot = value;
      at += 1;
      continue;
    }
    if (acceptListen && flag === "--public") {
      host = PUBLIC;
      publicAsked = true;
      continue;
    }
    if (acceptListen && flag === "--launcher") {
      launcher = true;
      continue;
    }
    if (acceptListen && flag === "--relay") {
      if (value === undefined) throw new UsageError("Cannot read --relay: no address follows");
      if (value.trim() === "") throw new UsageError("Cannot read --relay: the address is empty");
      relay = value;
      at += 1;
      continue;
    }
    if (acceptListen && flag === "--relay-id") {
      if (value === undefined) throw new UsageError("Cannot read --relay-id: no id follows");
      relayId = value;
      at += 1;
      continue;
    }
    if (acceptListen && flag === "--relay-key") {
      if (value === undefined) throw new UsageError("Cannot read --relay-key: no key follows");
      relayKey = value;
      at += 1;
      continue;
    }
    if (acceptListen && flag === "--host") {
      if (value === undefined) throw new UsageError("Cannot read --host: no address follows");
      if (value.trim() === "") throw new UsageError("Cannot read --host: the address is empty");
      if (publicAsked) {
        throw new UsageError(
          "Cannot read command line: --public already picks the listen address, do not give --host as well",
        );
      }
      host = value;
      hostAsked = true;
      at += 1;
      continue;
    }
    if (acceptListen && flag === "--port") {
      if (value === undefined) throw new UsageError("Cannot read --port: no number follows");
      const parsed = Number(value);

      if (value.trim() === "" || !Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
        throw new UsageError(`Cannot read --port: "${value}" is not a port number`);
      }
      port = parsed;
      at += 1;
      continue;
    }
    throw new UsageError(`Cannot read command line: unknown option "${flag}"`);
  }
  return {
    dataRoot,
    host,
    port,
    launcher,
    relay,
    relayId,
    relayKey,
    hostAsked: hostAsked || publicAsked,
  };
}

type TokenCommand =
  | { readonly kind: "create"; readonly dataRoot: string; readonly note: string }
  | { readonly kind: "list"; readonly dataRoot: string }
  | { readonly kind: "revoke"; readonly dataRoot: string; readonly id: string };

function parseTokenCommand(words: readonly string[]): TokenCommand {
  const [sub, ...rest] = words;
  if (sub === undefined) {
    throw new UsageError('Cannot run token: expected one of "create", "list" or "revoke"');
  }
  if (sub.startsWith("-")) {
    throw new UsageError(`Cannot run token: the subcommand comes first, and "${sub}" is an option`);
  }
  if (sub !== "create" && sub !== "list" && sub !== "revoke") {
    throw new UsageError(`Cannot run token: unknown subcommand "${sub}"`);
  }

  let dataRoot = resolveDataRoot();
  let note = "";
  const positionals: string[] = [];
  for (let at = 0; at < rest.length; at += 1) {
    const word = rest[at];
    const value = rest[at + 1];
    if (word === "--ai-zen-dir") {
      if (value === undefined) throw new UsageError("Cannot read --ai-zen-dir: no path follows");
      dataRoot = value;
      at += 1;
      continue;
    }
    if (word === "--note") {
      if (sub !== "create") {
        throw new UsageError(`Cannot read command line: --note is not an option of "token ${sub}"`);
      }
      if (value === undefined) throw new UsageError("Cannot read --note: no text follows");
      note = value;
      at += 1;
      continue;
    }
    if (word.startsWith("-")) {
      throw new UsageError(`Cannot read command line: unknown option "${word}"`);
    }
    positionals.push(word);
  }

  const [first, ...extra] = positionals;
  if (extra.length > 0) {
    throw new UsageError(`Cannot read command line: unexpected argument "${extra[0]}"`);
  }
  if (sub === "revoke") {
    if (first === undefined)
      throw new UsageError("Cannot run token revoke: missing the credential id");
    return { kind: "revoke", dataRoot, id: first };
  }
  if (first !== undefined) {
    throw new UsageError(`Cannot read command line: unexpected argument "${first}"`);
  }
  return sub === "create" ? { kind: "create", dataRoot, note } : { kind: "list", dataRoot };
}

function isoTime(at: number): string {
  return new Date(at).toISOString();
}

async function runToken(command: TokenCommand): Promise<number> {
  const paths = pathsFor(command.dataRoot);

  const store = new SqliteStore(paths.databaseFile);

  try {
    const credentials = new Credentials({ store, clock: systemClock, ids: coreIds });

    if (command.kind === "create") {
      const { credential, token } = credentials.create(command.note);
      const head = [`Credential: ${credential.id}`];
      if (command.note !== "") head.push(`Note: ${command.note}`);

      process.stdout.write(`${head.join("\n")}\n\n${token}\n\n`);
      process.stdout.write(
        "This token is shown only once; the store keeps only its SHA-256 digest\n",
      );
      process.stdout.write(
        "Hand it to the device that connects, as the token that device presents\n",
      );
      return 0;
    }

    if (command.kind === "list") {
      const rows = credentials.list();
      if (rows.length === 0) {
        process.stdout.write(
          'No credentials yet. Create one with "agents-host token create --note <note>"\n',
        );
        return 0;
      }
      process.stdout.write(`${rows.map(formatCredential).join("\n")}\n`);
      return 0;
    }

    const revoked = credentials.revoke(command.id);
    if (revoked === undefined) {
      writeStderr(`Cannot revoke a credential the store does not have: "${command.id}"`);
      return 1;
    }
    process.stdout.write(`Revoked ${revoked.credential.id}\n`);
    const revoked_at = revoked.credential.revoked_at;

    if (revoked.alreadyRevoked && revoked_at !== null) {
      process.stdout.write(`Already revoked at ${isoTime(revoked_at)}\n`);
    }
    return 0;
  } finally {
    store.close();
  }
}

function formatCredential(row: CredentialRow): string {
  const status = row.revoked_at === null ? "valid" : `revoked (${isoTime(row.revoked_at)})`;
  return row.note === "" ? `${row.id}  ${status}` : `${row.id}  ${status}  ${row.note}`;
}

interface SendCommand {
  readonly dataRoot: string;
  readonly session: string;
  readonly content: string;
  readonly priority?: "high" | "low";
  readonly source?: string;
  readonly idempotency_key?: string;
}

function parseSendCommand(words: readonly string[]): SendCommand {
  const dash = words.indexOf("--");
  if (dash < 0) {
    throw new UsageError('Cannot read command line: the message body goes after "--"');
  }
  const body = words.slice(dash + 1);
  if (body.length === 0) {
    throw new UsageError(
      'Cannot read command line: nothing follows "--", so there is no message body',
    );
  }

  let dataRoot = resolveDataRoot();
  let session: string | undefined;
  let priority: "high" | "low" | undefined;
  let source: string | undefined;
  let idempotency_key: string | undefined;
  for (let at = 0; at < dash; at += 1) {
    const flag = words[at];

    const value = at + 1 < dash ? words[at + 1] : undefined;
    if (flag === "--ai-zen-dir") {
      if (value === undefined) throw new UsageError("Cannot read --ai-zen-dir: no path follows");
      dataRoot = value;
      at += 1;
      continue;
    }
    if (flag === "--session") {
      if (value === undefined) throw new UsageError("Cannot read --session: no id or name follows");
      if (value.trim() === "")
        throw new UsageError("Cannot read --session: the id or name is empty");
      session = value;
      at += 1;
      continue;
    }
    if (flag === "--priority") {
      if (value === undefined) throw new UsageError("Cannot read --priority: no priority follows");
      if (value !== "high" && value !== "low") {
        throw new UsageError(`Cannot read --priority: "${value}" is not one of "high" or "low"`);
      }
      priority = value;
      at += 1;
      continue;
    }
    if (flag === "--source") {
      if (value === undefined) throw new UsageError("Cannot read --source: no label follows");

      source = value;
      at += 1;
      continue;
    }
    if (flag === "--idempotency-key") {
      if (value === undefined)
        throw new UsageError("Cannot read --idempotency-key: no key follows");
      idempotency_key = value;
      at += 1;
      continue;
    }
    throw new UsageError(`Cannot read command line: unknown option "${flag}"`);
  }
  if (session === undefined) {
    throw new UsageError("Cannot run send: --session names the session to deliver to");
  }
  return {
    dataRoot,
    session,
    content: body.join(" "),
    ...(priority === undefined ? {} : { priority }),
    ...(source === undefined ? {} : { source }),
    ...(idempotency_key === undefined ? {} : { idempotency_key }),
  };
}

async function runSend(command: SendCommand): Promise<number> {
  await ensureLocalHost(command.dataRoot, SPAWN_FLAGS);
  const outcome = await sendToSession(command);
  if (!outcome.ok) {
    writeStderr(outcome.sentence);
    return 1;
  }
  process.stdout.write(
    `${JSON.stringify({ session_id: outcome.session_id, message_id: outcome.message_id })}\n`,
  );
  return 0;
}

async function waitForSignal(): Promise<void> {
  await new Promise<void>((resolve) => {
    const finish = (): void => {
      process.off("SIGINT", finish);
      process.off("SIGTERM", finish);
      resolve();
    };
    process.on("SIGINT", finish);
    process.on("SIGTERM", finish);
  });
}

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

async function runApp(options: ServeOptions, deps: HostCliDeps): Promise<number> {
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

async function serve(options: ServeOptions): Promise<number> {
  relayDialOf(options, pathsFor(options.dataRoot));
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

async function runAcp(dataRoot: string): Promise<number> {
  const app = await ensureLocalHost(dataRoot, SPAWN_FLAGS);
  const outcome = await pipeAcp({ dataRoot, url: app.info.url });
  if (!outcome.ok) {
    writeStderr(outcome.sentence);
    return 1;
  }
  return 0;
}

async function runStop(dataRoot: string): Promise<number> {
  const paths = pathsFor(dataRoot);
  const running = await runningHost(paths, { t: translatorFor("en") });
  if (running === undefined) {
    writeStderr(`no app is running on this data root (${dataRoot}): nothing to stop`);
    return 0;
  }
  const found = localHostOf(paths);
  if (!found.ok) {
    if (found.problem === "no-token") {
      writeStderr(`Cannot present an app token: "${paths.tokenFile}" holds none`);
      return 1;
    }
    writeStderr(`Cannot reach the app at ${running.url}: ${localHostProblemText(found)}`);
    return 1;
  }
  const connected = await connectHost(found.info.url, {
    token: found.token,
    t: translatorFor("en"),
  });
  try {
    await connected.client.host.shutdown.mutate();
  } finally {
    await connected.socket.close();
  }
  writeStderr(`stopped the app at ${running.url} (pid ${running.pid})`);
  return 0;
}

function localHostProblemText(
  found: Extract<LocalHostLookup, { ok: false; problem: "unreadable" | "missing" | "dead" }>,
): string {
  if (found.problem === "unreadable") {
    return found.cause instanceof Error ? found.cause.message : String(found.cause);
  }
  if (found.problem === "missing") return "no discovery file";
  return `process ${String(found.info.pid)} is not running`;
}

async function printVersion(): Promise<number> {
  process.stdout.write(`${hostVersion()}\n`);
  return 0;
}

function helpAsked(argv: readonly string[]): boolean {
  const dash = argv.indexOf("--");
  return (dash < 0 ? argv : argv.slice(0, dash)).includes("--help");
}

export async function runHostCli(argv: readonly string[], deps: HostCliDeps): Promise<number> {
  if (helpAsked(argv)) {
    process.stdout.write(USAGE);
    return 0;
  }

  try {
    const { command, options } = splitCommand(argv);
    if (command === "app") return await runApp(parseOptions(options, true), deps);
    if (command === "serve") return await serve(parseOptions(options, true));
    if (command === "stop") return await runStop(parseOptions(options, false).dataRoot);
    if (command === "acp") return await runAcp(parseOptions(options, false).dataRoot);
    if (command === "send") return await runSend(parseSendCommand(options));
    if (command === "version") return await printVersion();
    if (command === "token") return await runToken(parseTokenCommand(options));
    throw new UsageError(`Cannot read command line: unknown command "${command}"`);
  } catch (cause) {
    if (cause instanceof UsageError) {
      writeStderr(cause.message);
      process.stderr.write(USAGE);
      return 2;
    }
    writeStderr(cause instanceof Error ? (cause.stack ?? cause.message) : String(cause));
    return 1;
  }
}
