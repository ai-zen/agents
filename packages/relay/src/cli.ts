#!/usr/bin/env node
import { readFileSync } from "node:fs";

import { startRelay } from "./Relay.js";
import { MIN_KEY_LENGTH } from "./protocol.js";

const DEFAULT_PORT = 8787;

const LOOPBACK = "127.0.0.1";

const PUBLIC = "0.0.0.0";

const USAGE = `usage: agents-relay [options]

options:
  --port <number>   listen port; 0 picks a free one; defaults to ${DEFAULT_PORT}
  --host <address>  listen address; defaults to ${LOOPBACK}
  --public          listen on every interface (${PUBLIC}); plain WebSocket only, no TLS
  --key <secret>    the pre-shared key hosts must present; at least ${MIN_KEY_LENGTH} characters
  --key-file <path> read the key from a file instead
  --help            print this message

The relay speaks plain WebSocket and terminates no TLS: put it behind a reverse proxy and hand out
wss:// addresses only. Health check: GET /healthz -> 200 ok.
`;

class UsageError extends Error {}

function writeStderr(line: string): void {
  process.stderr.write(`${line}\n`);
}

interface RelayCliOptions {
  readonly host: string;
  readonly port: number;
  readonly key: string | undefined;
  readonly keyFile: string | undefined;
}

function parseArgs(argv: readonly string[]): RelayCliOptions {
  let host = LOOPBACK;
  let port = DEFAULT_PORT;
  let publicAsked = false;
  let hostAsked = false;
  let key: string | undefined;
  let keyFile: string | undefined;

  for (let at = 0; at < argv.length; at += 1) {
    const flag = argv[at];
    const value = argv[at + 1];
    if (flag === "--public") {
      if (hostAsked) {
        throw new UsageError(
          "Cannot read command line: --host already picks the listen address, do not give --public as well",
        );
      }
      host = PUBLIC;
      publicAsked = true;
      continue;
    }
    if (flag === "--host") {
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
    if (flag === "--port") {
      if (value === undefined) throw new UsageError("Cannot read --port: no number follows");
      const parsed = Number(value);
      if (value.trim() === "" || !Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
        throw new UsageError(`Cannot read --port: "${value}" is not a port number`);
      }
      port = parsed;
      at += 1;
      continue;
    }
    if (flag === "--key") {
      if (value === undefined) throw new UsageError("Cannot read --key: no secret follows");
      key = value;
      at += 1;
      continue;
    }
    if (flag === "--key-file") {
      if (value === undefined) throw new UsageError("Cannot read --key-file: no path follows");
      keyFile = value;
      at += 1;
      continue;
    }
    throw new UsageError(`Cannot read command line: unknown option "${flag}"`);
  }

  if (key !== undefined && keyFile !== undefined) {
    throw new UsageError("Cannot read command line: give either --key or --key-file, not both");
  }
  if (key === undefined && keyFile === undefined) {
    throw new UsageError(
      "Cannot start the relay without a key: give --key <secret> or --key-file <path>",
    );
  }
  return { host, port, key, keyFile };
}

function keyOf(options: RelayCliOptions): string {
  const key = options.key ?? readKeyFile(options.keyFile ?? "");
  if (key.trim().length < MIN_KEY_LENGTH) {
    throw new UsageError(
      `Cannot use this relay key: it must be at least ${MIN_KEY_LENGTH} characters`,
    );
  }
  return key.trim();
}

function readKeyFile(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch (cause) {
    throw new KeyFileError(`Cannot read --key-file "${path}": ${(cause as Error).message}`);
  }
}

class KeyFileError extends Error {}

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

async function runRelayCli(argv: readonly string[]): Promise<number> {
  if (argv.includes("--help")) {
    process.stdout.write(USAGE);
    return 0;
  }
  try {
    const options = parseArgs(argv);
    const key = keyOf(options);
    const relay = await startRelay({
      host: options.host,
      port: options.port,
      key,
      log: writeStderr,
    });
    writeStderr(`listening on ws://${options.host}:${relay.port}`);
    await waitForSignal();
    await relay.close();
    writeStderr("stopped");
    return 0;
  } catch (cause) {
    if (cause instanceof UsageError) {
      writeStderr(cause.message);
      process.stderr.write(USAGE);
      return 2;
    }
    if (cause instanceof KeyFileError) {
      writeStderr(cause.message);
      return 1;
    }
    writeStderr(cause instanceof Error ? (cause.stack ?? cause.message) : String(cause));
    return 1;
  }
}

process.exitCode = await runRelayCli(process.argv.slice(2));
