import { existsSync } from "node:fs";

import type { HostPaths } from "@ai-zen/agents-sdk/host";

import { UsageError } from "../usage.js";
import { hostIdProblem, readOrCreateHostId, readRelayKey, relayKeyProblem } from "./identity.js";

export interface RelayDial {
  readonly url: string;
  readonly hostId: string;
  readonly hostKey: string;
}

export interface RelayFlags {
  readonly relay: string | undefined;
  readonly relayId: string | undefined;
  readonly relayKey: string | undefined;
}

const RELAY_LOOPBACK_HOSTS: ReadonlySet<string> = new Set([
  "127.0.0.1",
  "::1",
  "[::1]",
  "localhost",
]);

export function relayBaseOf(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new UsageError(`Cannot read --relay: "${raw}" is not an address`);
  }
  if (url.search !== "" || url.hash !== "") {
    throw new UsageError(
      "Cannot read --relay: give the base address only, without query or fragment",
    );
  }
  const scheme = url.protocol.replace(/:$/, "");
  if (scheme === "ws") {
    if (!RELAY_LOOPBACK_HOSTS.has(url.hostname)) {
      throw new UsageError(
        `Cannot read --relay: plain ws:// is only for a loopback relay (127.0.0.1 / ::1 / localhost), not "${url.hostname}"; use wss://`,
      );
    }
  } else if (scheme !== "wss") {
    throw new UsageError(`Cannot read --relay: "${raw}" is not a ws:// or wss:// address`);
  }
  return url.href.replace(/\/+$/, "");
}

export function relayHostIdOf(flags: RelayFlags, paths: HostPaths): string {
  if (flags.relayId === undefined) return readOrCreateHostId(paths.relayIdFile);
  const problem = hostIdProblem(flags.relayId.trim());
  if (problem !== null) throw new UsageError(problem);
  return flags.relayId.trim();
}

export function relayKeyOf(flags: RelayFlags, paths: HostPaths): string {
  if (flags.relayKey !== undefined) {
    if (existsSync(paths.relayKeyFile)) {
      throw new UsageError(
        `Cannot read command line: --relay-key and "${paths.relayKeyFile}" both give a key, keep one`,
      );
    }
    const problem = relayKeyProblem(flags.relayKey);
    if (problem !== null) throw new UsageError(problem);
    return flags.relayKey.trim();
  }
  let key: string;
  try {
    key = readRelayKey(paths.relayKeyFile);
  } catch (cause) {
    throw new UsageError(
      `Cannot start with --relay and no key: give --relay-key <key> or put the key in "${paths.relayKeyFile}" (${cause instanceof Error ? cause.message : String(cause)})`,
    );
  }
  const problem = relayKeyProblem(key);
  if (problem !== null) throw new UsageError(problem);
  return key;
}

export function relayDialOf(flags: RelayFlags, paths: HostPaths): RelayDial | undefined {
  if (flags.relay === undefined) {
    if (flags.relayId !== undefined) {
      throw new UsageError("Cannot read command line: --relay-id needs --relay");
    }
    if (flags.relayKey !== undefined) {
      throw new UsageError("Cannot read command line: --relay-key needs --relay");
    }
    return undefined;
  }
  return {
    url: relayBaseOf(flags.relay),
    hostId: relayHostIdOf(flags, paths),
    hostKey: relayKeyOf(flags, paths),
  };
}
