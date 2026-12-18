/**
 * 经中转那一路的两样身份：`hostId`（路由键，`<数据根>/v2/run/relay-id`）与 `hostKey`（预共享密钥，
 * `<数据根>/v2/run/relay.key`）。
 *
 * 两样都**不进 `settings.json`**：那是一份可以贴到别处去的文本，而密钥是凭证（`TRD.md` §18.6）。
 * 落点在 `@ai-zen/agents-sdk` 的 `host/paths.ts`（唯一出处），这里只管怎么读、怎么造：
 *
 * - `hostId`：宿主自己造一次（12 字节随机 → 24 位十六进制，与 `hostIdSchema` 对得住），写下来之后每次都读它。
 *   已有那份不合法就当场抛（不静默重造：换一个 id 等于从那台中转上「换了个人」）。
 * - `hostKey`：**只读、从不造**——它是人与中转之间约定的一串，宿主不知道、也不该替人定。
 *
 * 这两个函数都给命令行那一层用：哪一样从旗标来、哪一样从文件来是产品决定，在 `packages/host/src/cli.ts`。
 */
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { MIN_KEY_LENGTH, hostIdSchema } from "@ai-zen/agents-relay/protocol";

/** `hostId` 那一格的错句（合法时 `null`）：形状说的是 `protocol.ts` 那一份正则 */
export function hostIdProblem(value: string): string | null {
  if (hostIdSchema.safeParse(value).success) return null;
  return `Cannot use this relay id: it must be 1-64 characters of A-Z a-z 0-9 _ - (got "${value}")`;
}

/** `hostKey` 那一格的错句（合法时 `null`）：不到 `MIN_KEY_LENGTH` 字符就是能猜的 */
export function relayKeyProblem(value: string): string | null {
  if (value.trim().length >= MIN_KEY_LENGTH) return null;
  return `Cannot use this relay key: it must be at least ${MIN_KEY_LENGTH} characters`;
}

function readTrimmed(file: string): string | undefined {
  try {
    return readFileSync(file, "utf8").trim();
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw cause;
  }
}

/** 一行一个值，先写临时名再 rename（同 `@ai-zen/agents-sdk` 的 `server/HostFile.ts`：写到一半被杀不留半份） */
function writeLine(file: string, value: string): void {
  mkdirSync(dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, `${value}\n`, { encoding: "utf8", mode: 0o600 });
  try {
    renameSync(temporary, file);
  } catch (cause) {
    rmSync(temporary, { force: true });
    throw cause;
  }
}

/**
 * 读那份 `relay-id`：在、非空、形状对 → 原样交回；不在 / 空 → 造一个写下去再交回（**只造这一次**）；
 * 在但形状不对 → 抛（不悄悄换一个 id）。
 */
export function readOrCreateHostId(file: string): string {
  const existing = readTrimmed(file);
  if (existing !== undefined && existing !== "") {
    const problem = hostIdProblem(existing);
    if (problem !== null) throw new Error(`${problem} in "${file}"`);
    return existing;
  }
  const hostId = randomBytes(12).toString("hex");
  writeLine(file, hostId);
  return hostId;
}

/** 读那份 `relay.key`：不在或为空就是「还没有人交付这一串」，当场抛（不替人猜一个） */
export function readRelayKey(file: string): string {
  const key = readTrimmed(file);
  if (key === undefined || key === "") {
    throw new Error(`Cannot read the relay key: "${file}" holds none`);
  }
  return key;
}
