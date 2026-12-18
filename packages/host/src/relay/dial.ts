/**
 * `--relay` / `--relay-id` / `--relay-key` 这三个旗标的判据与归一：从命令行给的那几个字符串算成一次拨号
 * 要的那三格（地址、登记用的 id、预共享密钥）。
 *
 * 为什么判据留在这里而不进插件：这三格里每一格都能是**用法错**（地址不是 wss://、url 带 query、
 * `--relay-key` 与文件里那一份同时给、`--relay-id` 没配 `--relay`），而用法错要退 2、并且要发生在装配
 * 之前（`cli.ts` 的 `serve` 第一件事就是它）。插件 `trpcServe` 收到的是算好的那三格，它只负责接线。
 */
import { existsSync } from "node:fs";

import type { HostPaths } from "@ai-zen/agents-sdk/host";

import { UsageError } from "../usage.js";
import { hostIdProblem, readOrCreateHostId, readRelayKey, relayKeyProblem } from "./identity.js";

/** 经中转那一路要的那几样：地址（去掉尾斜杠的基）、登记用的 id、预共享密钥 */
export interface RelayDial {
  readonly url: string;
  readonly hostId: string;
  readonly hostKey: string;
}

/** 这三个旗标原样交进来（没给就是 `undefined`）：它们与别的旗标一起被解析，但判据只在这里 */
export interface RelayFlags {
  readonly relay: string | undefined;
  readonly relayId: string | undefined;
  readonly relayKey: string | undefined;
}

/** `ws://` 只给回环：公网那一跳只走 `wss://`（PM 2026-12-16 裁决；同机反代与自测也要那一格） */
const RELAY_LOOPBACK_HOSTS: ReadonlySet<string> = new Set([
  "127.0.0.1",
  "::1",
  "[::1]",
  "localhost",
]);

/**
 * `--relay` 那个地址归一成「基地址」（不带尾斜杠），三条判据不成立都抛 `UsageError`：
 * - scheme 只认 `wss://`；`ws://` 只在主机是回环时收，因为明文拖上公网等于把整条隧道摊开；
 * - 不带 query / hash，因为那是给某一次请求的，不是一台中转的身份；
 * - path 只当前缀：`wss://relay.example.com/ai-zen` 拨到 `<前缀>/c` 与 `<前缀>/a`。
 */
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

/** 登记用的 id：给了就用它（并当场校一次形状），没给就取数据根里那一份，没有就现造一个 */
export function relayHostIdOf(flags: RelayFlags, paths: HostPaths): string {
  if (flags.relayId === undefined) return readOrCreateHostId(paths.relayIdFile);
  const problem = hostIdProblem(flags.relayId.trim());
  if (problem !== null) throw new UsageError(problem);
  return flags.relayId.trim();
}

/**
 * 预共享密钥：`--relay-key` 与 `<数据根>/v2/run/relay.key` **只能给一个**。两个都在就是两个都在定同一件
 * 事（同 `--public` 与 `--host` 那一条），都没给也是一次用法错（句子点名两个来源）。
 */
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

/**
 * 把 `--relay*` 那三格落成一次拨号要的几样；不给 `--relay` 就是 `undefined`（本机那一档，一个字节都不变）。
 * `--relay` 没给而 `--relay-id` / `--relay-key` 给了是用法错：那两格只属于中转那一路。
 */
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
