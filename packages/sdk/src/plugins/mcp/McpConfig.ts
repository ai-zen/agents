/**
 * MCP 配置面：五层 `mcp.json` 合成一份清单，并回答「这一条写在哪一层」与「写回哪一层」。
 *
 * 这一笔只做配置面：不连接任何服务器、没有 `load_mcp` / `call_mcp_tool`。
 *
 * 三个决定写在这里，因为它们决定了这一段的形状：
 *
 * 1. **不留缓存**（旧版 `mcp.ts:52-55` 同一口径）：这几份文件用户随时会手改，缓存一份就要回答
 *    「什么时候让它失效」。所以每次问都是现读，`reload()` 是那件「我现在就读一遍」的显式动作，
 *    盘上改了之后哪怕不调它，下一次问也已经是最新的一份。
 * 2. **停用不是删除**：停用的那一条既在带层归属的清单里（`entries`），又占着这个名字，于是近层
 *    停用会取消远层同名的那一份（`discover.ts` 的认领次序）。想让它回来，往它所在的那一层写一份
 *    启用着的定义即可 —— 那一层文件里那条的 `disabled` 会被去掉。
 * 3. **不可写的层交回一个值，不抛**：拒是一种正常结果（界面就在旁边等人改主意），所以
 *    `save` / `remove` 交回 {@link McpWriteResult}，宿主不会因为一次点错而中断。
 *
 * 这里会出什么错：把五层里读不出来的那一份当成「没有这一层」而不留痕 —— 坏掉的往往正是人刚手改
 * 的那一份，清单上只是少了几条。所以读的每一路都在 `discover.ts` 里各记一句。
 */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import type { App, Paths } from "../../app/App.js";
import { asRecord, describe } from "../../app/document.js";
import { mcpEntries, mcpFilePath, mcpFiles, mcpServers, scanMcpFiles } from "./discover.js";
import {
  MCP_WRITABLE_LAYERS,
  type McpConnectable,
  type McpEntry,
  type McpLayer,
  type McpRejectReason,
  type McpServer,
  type McpWriteResult,
} from "./records.js";

export type McpConfigDeps = Pick<App, "paths" | "log">;

export class McpConfig {
  constructor(private readonly app: McpConfigDeps) {}

  /**
   * 把盘读一遍：坏文件各记一句。
   *
   * 读到的内容不留下（见上面第 1 条），所以这一趟的产物就是那几句关于坏文件的话，以及「下一片
   * 要重连时该挂在哪一个动作上」这处接缝。`App.start()` 调它，是为了启动那一刻就把写坏的那份
   * 说出来，而不是等第一个项目问起清单时才发现。
   *
   * 不给目录时读的是不依赖项目的那两层（数据根、用户主目录）：宿主启动那一刻还不认识任何项目，
   * 项目那三层没有目录可拼。
   */
  async reload(cwd?: string): Promise<void> {
    await scanMcpFiles(mcpFiles(cwd, this.app.paths), this.app.log);
  }

  /**
   * 现在能连哪些，近层在前：停用的不在、传输方式推不出来的不在，而它们照样占住了名字
   * （合并方向与旧版同一口径：`discover.ts:56-66`，「靠前的文件优先，先到先得」）。
   */
  async servers(cwd?: string): Promise<readonly McpConnectable[]> {
    return mcpServers(await this.scan(cwd));
  }

  /**
   * 整份清单连同层归属：停用的也在、连不上的也在。每条带着它所在的文件路径 —— 重新启用一条读的
   * 是那一份，不是合并之后的那份清单。
   */
  async entries(cwd?: string): Promise<readonly McpEntry[]> {
    return mcpEntries(await this.scan(cwd));
  }

  /**
   * 往一层写一台。只动被点名的那一条，文件里其他键、这一层那条上这一版不认识的键都原样留着
   * （旧版 `mcp.ts:107-116`、`:170-180`）。
   *
   * 写一份不带 `disabled` 的定义，等于把这一层那条的停用去掉 —— 「重新启用一条」就是这一手。
   */
  async save(cwd: string, layer: McpLayer, server: McpServer): Promise<McpWriteResult> {
    const opened = await this.openForWrite(cwd, layer);
    if (!opened.ok) return opened;

    const existing = asRecord(opened.servers[server.id]);
    const merged: Record<string, unknown> = { ...existing, ...entryOf(server) };
    // 启用：把这一层那条上的 `disabled` 从文件里去掉。旧版靠「显式写一格 `undefined` 盖掉旧的
    // `true`」（`{...existing, ...entryOf(server)}` 之后再落盘，那一格消失）；这里写明白，因为
    // 「停用的那一条仍然占着名字」这条语义不该靠序列化的偶然
    if (server.disabled !== true) delete merged.disabled;

    opened.servers[server.id] = merged;
    await this.write(opened.path, opened.file);
    return { ok: true, path: opened.path };
  }

  /**
   * 从一层删一台。这一层里没有它时交回 `not-found`：说明它来自更远的一层，删这一层什么也删不掉，
   * 不能报成功（旧版 `mcp.ts:118-132` 同一判断）。删掉一条会让更远一层的同名定义重新生效 ——
   * 想停一台服务器要用 `save` 一份 `disabled: true` 的，不是删。
   */
  async remove(cwd: string, layer: McpLayer, name: string): Promise<McpWriteResult> {
    const opened = await this.openForWrite(cwd, layer);
    if (!opened.ok) return opened;

    if (opened.servers[name] === undefined) {
      return {
        ok: false,
        reason: "not-found",
        path: opened.path,
        message: `MCP 配置「${opened.path}」里没有名为「${name}」的服务器`,
      };
    }

    delete opened.servers[name];
    await this.write(opened.path, opened.file);
    return { ok: true, path: opened.path };
  }

  /** 一层文件里的那几格：写回要的是解析出来的原始文档，不是归一化之后的那一份 */
  private async scan(cwd?: string) {
    return scanMcpFiles(mcpFiles(cwd, this.app.paths), this.app.log);
  }

  /**
   * 写回要的那一份：文件原样，`mcpServers` 缺了就按空表算（这一层第一次存服务器时正是这种情形，
   * 而文件里其余的键仍要跟着走）。
   *
   * 读不出 JSON 就不写并交回 `unreadable`：覆盖一份读不出来的文件，等于把人的配置换成宿主自己造的
   * 这一份。这里与读的那一路处置不同、也不该相同 —— 读的那一路把它当空层（并记一句），写的那一路
   * 不能把「空层」落盘。
   */
  private async openForWrite(
    cwd: string,
    layer: McpLayer,
  ): Promise<
    | {
        readonly ok: true;
        readonly path: string;
        readonly file: Record<string, unknown>;
        readonly servers: Record<string, unknown>;
      }
    | {
        readonly ok: false;
        readonly reason: McpRejectReason;
        readonly path: string;
        readonly message: string;
      }
  > {
    const path = mcpFilePath(layer, cwd, this.app.paths);

    if (!MCP_WRITABLE_LAYERS.includes(layer)) {
      return {
        ok: false,
        reason: "not-writable",
        path,
        message: `MCP 配置「${path}」不由宿主写入`,
      };
    }

    let text: string;
    try {
      text = await readFile(path, "utf-8");
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException | undefined)?.code === "ENOENT") {
        const file: Record<string, unknown> = {};
        const servers: Record<string, unknown> = {};
        file.mcpServers = servers;
        return { ok: true, path, file, servers };
      }
      return {
        ok: false,
        reason: "unreadable",
        path,
        message: `读不出 MCP 配置「${path}」：${describe(cause)}`,
      };
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (cause) {
      return {
        ok: false,
        reason: "unreadable",
        path,
        message: `解不开 MCP 配置「${path}」：${describe(cause)}`,
      };
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return {
        ok: false,
        reason: "unreadable",
        path,
        message: `读不出 MCP 配置「${path}」：它不是一个 JSON 对象`,
      };
    }

    const file = parsed as Record<string, unknown>;
    const declared = file.mcpServers;
    // 这一格缺着按空表算；在但不是对象时那份文件不是这一版认识的形状 —— 照读的那一路当空表再落盘，
    // 就把里面原本写着的东西换掉了
    if (
      declared !== undefined &&
      (typeof declared !== "object" || declared === null || Array.isArray(declared))
    ) {
      return {
        ok: false,
        reason: "unreadable",
        path,
        message: `读不出 MCP 配置「${path}」：它的 mcpServers 不是一个对象`,
      };
    }
    const servers = asRecord(declared);
    file.mcpServers = servers;
    return { ok: true, path, file, servers };
  }

  /** 原子写：先写同目录临时文件再 `rename`，免得留下半份配置（旧版 `infra/files.ts` 同一手法） */
  private async write(path: string, document: Record<string, unknown>): Promise<void> {
    await mkdir(dirname(path), { recursive: true });
    const temporary = `${path}.${process.pid}.tmp`;
    await writeFile(temporary, `${JSON.stringify(document, null, 2)}\n`, "utf-8");
    await rename(temporary, path);
  }
}

/**
 * 写回时那一格的传输方式改回文件里的标准键名 `type`：读的时候三个别名都认，写只写标准那一个 ——
 * 一份文件里同时留着 `type` 与 `transport` 之后，人改哪一个都可能不生效（旧版 `mcp.ts:280-287`）。
 *
 * `id` 不进正文：它是文件里的那个键。这一版不认识的键不在 `server` 上，所以这一步也写不出它们；
 * 它们由 `save` 与文件里原来那条合并时原样带过去。
 */
function entryOf(server: McpServer): Record<string, unknown> {
  const { id: _id, transport, ...rest } = server;
  return { ...rest, ...(transport === undefined ? {} : { type: transport }) };
}
