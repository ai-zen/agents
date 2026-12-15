/**
 * MCP 的读：五个文件各读一遍、按「近层赢」合并成一份、并记住每条来自哪一层。
 *
 * 纯读盘：不碰 `App`、不知道权限、不建连接 —— 哪几个文件由 `mcpFiles` 给，收不收只看盘上的字节。
 * 三条产品事实落在这一段里：
 *
 * - **近层那一条先占住名字，占住之后再判收不收**：所以写成 `disabled: true` 的条目同样占住名字，
 *   远处同名的定义不该越过它生效（旧版 `sdk/src/scope/plugins/mcp/discover.ts:95-106`）。删掉一条
 *   会让更远一层的同名定义重新出现，停用不会 —— 这就是「停用 ≠ 删除」的实现处。
 * - **不是对象的那一条连名字都不占**，而数组算对象：它占住名字、给不出服务器，与旧版同一处判据
 *   （`discover.ts:98-99` 判对象，`normalizeConfig` 认不出传输方式于是不收）。
 * - **读不出来 ≠ 这一层没有东西**：文件不在（ENOENT）是安静的空层，正常的空数据根本不长这样；
 *   读不出、解析不出、`mcpServers` 不是对象，各记一句再当这一层空着。把这两种混在一起，坏掉的
 *   那份文件就只剩下「清单里少了几条」，谁都不知道为什么少了。
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import type { Paths } from "../../app/App.js";
import type { Log } from "../../app/ports.js";
import { asArray, asRecord, describe, textOf } from "../../app/document.js";
import {
  MCP_LAYERS,
  type McpConnectable,
  type McpEntry,
  type McpLayer,
  type McpServer,
  type McpTransport,
} from "./records.js";

/** 一层文件：哪一层、盘上在哪儿 */
export interface McpFile {
  readonly layer: McpLayer;
  readonly path: string;
}

/** 一个文件读出来的那一格 `mcpServers`；读不出来是空表（坏文件各记过一句） */
export interface ScannedLayer extends McpFile {
  readonly servers: Readonly<Record<string, unknown>>;
}

/** 项目自己那三层：没有目录就没有可读的文件 */
const PROJECT_LAYERS: readonly McpLayer[] = ["workspace", "workspaceAiZen", "workspaceAgents"];

/**
 * 五层文件的路径，近的在前。
 *
 * 不给目录时交回的是不依赖项目的那两层：宿主启动那一刻还不认识任何项目，`<项目>` 无从谈起
 * （旧版 `mcp.ts:156-158` 的 `paths(cwd)` 也要一个 cwd）。
 *
 * 用户主目录那一格型上一定有，但仓里几个不参与类型检查的 `.mjs` 探针还在按五格字面量造
 * `Paths`：少了这一格就当这台宿主没有那一层，其余四层照读（与 `skills/SkillSource.ts` 同一个处置）。
 */
export function mcpFiles(cwd: string | undefined, paths: Paths): readonly McpFile[] {
  const home: string | undefined = paths.homeDir;
  const files: McpFile[] = [];
  for (const layer of MCP_LAYERS) {
    if (cwd === undefined && PROJECT_LAYERS.includes(layer)) continue;
    if (layer === "userAgents" && (home === undefined || home === "")) continue;
    files.push({ layer, path: mcpFilePath(layer, cwd ?? "", paths) });
  }
  return files;
}

/**
 * 某一层的文件路径（旧版 `mcp.ts:134-147` 的同一张表）。
 *
 * 公开是因为写回要用它：哪一层写进哪个文件，与读的那一份必须是同一处拼出来的。项目那三层的
 * `cwd` 有用，`user` 那一层在数据根这一代的目录下（`paths.generationDir`）、与 `cwd` 无关。
 *
 * 这一份文件不加我们自己的 `version` 那一格：五层链与文件形状是 MCP 生态的（`app/generation.ts`）。
 */
export function mcpFilePath(layer: McpLayer, cwd: string, paths: Paths): string {
  switch (layer) {
    case "workspace":
      return join(cwd, ".mcp.json");
    case "workspaceAiZen":
      return join(cwd, ".ai-zen", "mcp.json");
    case "workspaceAgents":
      return join(cwd, ".agents", "mcp.json");
    case "user":
      // 数据根那一层：`<数据根>/v2/mcp.json`（这一代自己的目录，两代不共用那个 `mcp.json`）
      return join(paths.generationDir, "mcp.json");
    case "userAgents":
      return join(paths.homeDir, ".agents", "mcp.json");
  }
}

/** 按给定次序读这几个文件，一个文件一条（读失败也在，空表） */
export async function scanMcpFiles(
  files: readonly McpFile[],
  log: Log,
): Promise<readonly ScannedLayer[]> {
  const scanned: ScannedLayer[] = [];
  for (const file of files) scanned.push(await readLayer(file, log));
  return scanned;
}

async function readLayer(file: McpFile, log: Log): Promise<ScannedLayer> {
  const empty: ScannedLayer = { ...file, servers: {} };

  let text: string;
  try {
    text = await readFile(file.path, "utf-8");
  } catch (cause) {
    // 文件不在是安静的空层；读不动（权限、是个目录）要说一句 —— 那两种在这一层看起来是一样的，
    // 只是前一种是正常，后一种是「本来有东西却没读到」
    if (isMissing(cause)) return empty;
    log.warn(`[mcp] Cannot read "${file.path}": ${describe(cause)}; this layer contributes nothing`);
    return empty;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (cause) {
    log.warn(`[mcp] Cannot parse "${file.path}": ${describe(cause)}; this layer contributes nothing`);
    return empty;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    log.warn(`[mcp] Cannot read "${file.path}": it is not a JSON object; this layer contributes nothing`);
    return empty;
  }

  const raw = asRecord(parsed);
  const declared = raw.mcpServers;
  // 这一格缺着是正常的：一份还没写服务器的文件就是这样
  if (declared === undefined) return empty;
  if (typeof declared !== "object" || declared === null || Array.isArray(declared)) {
    log.warn(
      `[mcp] Cannot read "${file.path}": its "mcpServers" is not an object; this layer contributes nothing`,
    );
    return empty;
  }
  return { ...file, servers: declared as Record<string, unknown> };
}

/**
 * 合并之后「现在能连哪些」，近层在前。
 *
 * 停用的、传输方式推不出来的都不在里面，而它们照样占住了名字 —— 合并方向因此是「近层赢」，
 * 与旧版 `discoverMcpServers` 的先到先得同一口径（`discover.ts:56-66` 的注释与 `:95-106` 的实现）。
 */
export function mcpServers(scanned: readonly ScannedLayer[]): readonly McpConnectable[] {
  const servers: McpConnectable[] = [];
  eachClaimed(scanned, (name, raw) => {
    const server = serverOf(name, raw);
    if (server.disabled === true || server.transport === undefined) return;
    servers.push({ ...server, transport: server.transport });
  });
  return servers;
}

/**
 * 带层归属的整份清单，近层在前：停用的也在，连不上的也在。
 *
 * 与 {@link mcpServers} 不是同一份的两个名字：那边回答「现在能连哪些」，这边回答「这些服务器
 * 各写在哪一层、哪一条被停用了」。两个问题共用一趟认领，所以「谁占住了这个名字」只有一处判断。
 */
export function mcpEntries(scanned: readonly ScannedLayer[]): readonly McpEntry[] {
  const entries: McpEntry[] = [];
  eachClaimed(scanned, (name, raw, file) => {
    entries.push({ server: serverOf(name, raw), layer: file.layer, path: file.path });
  });
  return entries;
}

/**
 * 一趟走完五层，逐条认领名字并把这一条交给 `visit`。
 *
 * 认领写在判收之前：`seen` 先记下这个名字，再交给 `visit` 决定这一条算不算 —— 一条
 * `disabled: true` 也是这一层对这个名字的发言。不是对象的那一条不占名字（`null`、`true`、
 * 一个字符串都是「这一层没说过它」）。
 */
function eachClaimed(
  scanned: readonly ScannedLayer[],
  visit: (name: string, raw: Record<string, unknown>, file: McpFile) => void,
): void {
  const seen = new Set<string>();
  for (const file of scanned) {
    for (const name of Object.keys(file.servers)) {
      if (seen.has(name)) continue;
      const entry = file.servers[name];
      if (typeof entry !== "object" || entry === null) continue;
      seen.add(name);
      visit(name, entry as Record<string, unknown>, file);
    }
  }
}

/** 传输方式：先认声明的那一格（三个别名，`type` 优先），认不出来再按 `command` / `url` 推断 */
function transportOf(raw: Record<string, unknown>): McpTransport | undefined {
  const declared = raw.type ?? raw.transport ?? raw.transportType;
  if (declared === "stdio" || declared === "http" || declared === "sse") return declared;
  // 旧版 `discover.ts:49-53` 的推断次序：先看 command，再看 url
  if (textOf(raw.command) !== undefined) return "stdio";
  if (textOf(raw.url) !== undefined) return "http";
  return undefined;
}

/** 一条原始条目里这一版认识的字段；其余键不认识，也不往外投影（写回时由写的那一路原样保留） */
function serverOf(name: string, raw: Record<string, unknown>): McpServer {
  const transport = transportOf(raw);
  const description = textOf(raw.description);
  const command = textOf(raw.command);
  const url = textOf(raw.url);
  const args = asArray(raw.args).filter((item): item is string => typeof item === "string");
  const env = stringMapOf(raw.env);
  const headers = stringMapOf(raw.headers);
  const oauth = objectOf(raw.oauth);
  return {
    id: name,
    ...(transport === undefined ? {} : { transport }),
    ...(raw.disabled === true ? { disabled: true } : {}),
    ...(description === undefined ? {} : { description }),
    ...(command === undefined ? {} : { command }),
    ...(args.length === 0 ? {} : { args }),
    ...(env === undefined ? {} : { env }),
    ...(url === undefined ? {} : { url }),
    ...(headers === undefined ? {} : { headers }),
    ...(oauth === undefined ? {} : { oauth }),
  };
}

/** 一格「字符串到字符串」的映射：值不是字符串的那几格丢掉，一格都不剩就是没给 */
function stringMapOf(value: unknown): Readonly<Record<string, string>> | undefined {
  const raw = asRecord(value);
  const found: Record<string, string> = {};
  for (const [key, item] of Object.entries(raw)) {
    if (typeof item === "string") found[key] = item;
  }
  return Object.keys(found).length === 0 ? undefined : found;
}

/** 一格对象（`oauth` 那样「形状随后再说」的）：不是对象、是数组、是 `null` 都算没配 */
function objectOf(value: unknown): Readonly<Record<string, unknown>> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  return value as Readonly<Record<string, unknown>>;
}

function isMissing(cause: unknown): boolean {
  return (cause as NodeJS.ErrnoException | undefined)?.code === "ENOENT";
}

