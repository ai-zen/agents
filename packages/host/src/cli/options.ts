import { LOOPBACK_ADDRESS, resolveDataRoot } from "@ai-zen/agents-sdk";
import {
  UsageError,
  hostAddressOf,
  portNumberOf,
  refuseHostAfterPublic,
  refusePublicAfterHost,
} from "@ai-zen/agents-relay";

const DEFAULT_PORT = 8790;

const PUBLIC = "0.0.0.0";

export const USAGE = `usage: agents-host <command> [options]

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

export function splitCommand(argv: readonly string[]): {
  command: string;
  options: readonly string[];
} {
  const first = argv[0];
  if (first === undefined || first.startsWith("-")) return { command: "serve", options: argv };
  return { command: first, options: argv.slice(1) };
}

export function helpAsked(argv: readonly string[]): boolean {
  const dash = argv.indexOf("--");
  return (dash < 0 ? argv : argv.slice(0, dash)).includes("--help");
}

function dataRootOf(value: string | undefined): string {
  if (value === undefined) throw new UsageError("Cannot read --ai-zen-dir: no path follows");
  return value;
}

export interface ServeOptions {
  readonly dataRoot: string;
  readonly host: string;
  readonly port: number;
  readonly launcher: boolean;

  readonly relay: string | undefined;
  readonly relayId: string | undefined;
  readonly relayKey: string | undefined;

  readonly hostAsked: boolean;
}

export function parseOptions(options: readonly string[], acceptListen: boolean): ServeOptions {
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
      dataRoot = dataRootOf(value);
      at += 1;
      continue;
    }
    if (acceptListen && flag === "--public") {
      refusePublicAfterHost(hostAsked);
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
      host = hostAddressOf(value);
      refuseHostAfterPublic(publicAsked);
      hostAsked = true;
      at += 1;
      continue;
    }
    if (acceptListen && flag === "--port") {
      port = portNumberOf(value);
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

export type TokenCommand =
  | { readonly kind: "create"; readonly dataRoot: string; readonly note: string }
  | { readonly kind: "list"; readonly dataRoot: string }
  | { readonly kind: "revoke"; readonly dataRoot: string; readonly id: string };

export function parseTokenCommand(words: readonly string[]): TokenCommand {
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
      dataRoot = dataRootOf(value);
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

export interface SendCommand {
  readonly dataRoot: string;
  readonly session: string;
  readonly content: string;
  readonly priority?: "high" | "low";
  readonly source?: string;
  readonly idempotency_key?: string;
}

export function parseSendCommand(words: readonly string[]): SendCommand {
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
      dataRoot = dataRootOf(value);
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
