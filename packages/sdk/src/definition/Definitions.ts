/**
 * 定义域：数据根下 `agents/*.json` 每一份文件就是一条 Agent 定义。
 *
 * 读盘有两个口：启动那一刻 {@link Definitions.load} 把整个目录读一遍（写面写完之后也走它，
 * `workspace.reload` 那只手同样），而「唤醒一段会话」与「跑一次一次性会话」走
 * {@link Definitions.refresh} —— 只读那一条自己那个文件。
 * 旧版每次问定义都是后者：`definitions.get()` 落到
 * `reference/agents/packages/host/src/modules/config/agents.ts:64-68` 的 `repository.read(id)`，
 * 一次 `readFile`，影响面只落在指名用它的那一段。
 * 读不出来、JSON 坏了的那一条跳过并记一句，不让一份坏文件把整台宿主拖死 —— 少一条定义，受影响的只是
 * 指名要它的那几个会话。
 * 这里会出什么错：把一条读坏的文件当成一条空定义放进表里，指名用它的会话于是悄悄落到全局默认，
 * 而用户以为自己绑的那一条生效了。
 *
 * 读面是三层，因为读的人有三种：运行时只要那几格（`AgentDefinition`：绑的模型、四维权限，加上
 * 模块认领的那一袋扩展格 —— `definition/records.ts`）；客户端的编辑器要**整份文档**（名字、提示词、
 * `custom`、时间戳一格都不能少 —— 丢了再存回来就是把用户没看见的那几格删掉）；唤醒一段会话要的是
 *「那几格 + 这条定义里的提示词」（{@link Definitions.refresh} 交回的那一份）。三份都由同一次
 * `readOne` 拆出来，不各自读一遍文件。
 *
 * 扩展格那一袋不是这里读的：`readOne` 把文件交给 `definitionExtOf`，它按认领表（`app.rows`）逐格问
 * 认领方「文件里你那一格在这个键上、怎么归一」（`TRD.md` §4.3）。所以这一份文件里一个模块的键名都
 * 不出现 —— 不装哪个模块，那一格就真的不在（§4.2）。
 *
 * 写面只有一处：{@link Definitions.write}（落盘 → 把目录整份重读）。进来那一份文档由
 * `definition/edits.ts` 校验并拼好 —— 与配置那一侧「规则在 `config/models.ts`、写盘只在
 * `Config.patch()`」同一个分工：过程里谁也不自己写文件。
 */
import { readdir, readFile, rm } from "node:fs/promises";
import { basename, join } from "node:path";

import type { AgentNS } from "@ai-zen/agents-core";

import type { App } from "../app/App.js";
import type { Log } from "../app/ports.js";
import { writeJsonFile } from "../config/bootstrap.js";
import { asRecord, describe, textOf } from "../app/document.js";
import { ownGenerationProblem, stamped } from "../app/generation.js";
import type { RowCells } from "../app/Rows.js";
import { HostError } from "../link/hostError.js";
import { messagesOf, permissionsOf } from "./fields.js";
import {
  type AgentDefinition,
  type AgentDefinitionRow,
  agentDefinitionWireRowOf,
  definitionExtOf,
} from "./records.js";

/** 定义行那一份形状由这儿转出一次（`document()` 以外的人一直从这一处拿） */
export type { AgentDefinition } from "./records.js";

export type DefinitionsDeps = Pick<App, "paths" | "log" | "rows">;

/**
 * 标识就是磁盘上的文件名（`<数据根>/agents/<id>.json`）。这条判据在本仓只有这一处：写盘前那一判
 * （`definition/edits.ts`）与写盘口自己都要问它 —— 两处各写一套正则，总有一处会松一格，而松掉的
 * 那一格是一个能走出目录的 id。
 *
 * 首字符不许是点、下划线、连字符：`.json`、`..` 这类名字在目录里看着像残骸，且 `..` 会走出目录。
 * 旧版同一条（`reference/agents/.../modules/config/agents.ts:43`）。
 */
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * 定义文件里核心自己认得的那几格：读的（`id` / `modelId` / `permissions` / `messages`）、写进去的
 *（`custom` 与两个时间戳）、这一代的印记（`version`）、编辑器看得到的那两个名字格，加上 `function`
 *（子代理那一域按它认这一条定义也是一把工具，`definition/fields.ts` 的 `subAgentFunctionOf`）。
 *
 * 模块认的那几格不在这里：它们由认领方说来（`app.rows.claims("definition")` 的 `fileKey` 顶上那一段），
 * 这一份文件里因此一个模块的键名都不出现（§4.2）。
 */
const DEFINITION_FIELDS = [
  "id",
  "name",
  "description",
  "modelId",
  "permissions",
  "messages",
  "function",
  "custom",
  "createdAt",
  "updatedAt",
  "version",
] as const;

/** 这个字符串能不能当一条定义的 id（也就是它的文件名） */
export function isAgentId(id: string): boolean {
  return ID_PATTERN.test(id);
}

/**
 * {@link Definitions.refresh} 交回的那一份：这一段用得上的全部 —— 折出来的那几格，以及这条定义里的
 * 提示词。两样都要的理由：唤醒要拿那几格去装配（权限）、去解析模型、去挂硬线（认领方抬上来的
 * 那一格），同时要把 `messages` 铺成初始记忆；分两次问就是两次读盘、两个读数。
 *
 * `messages` 是一份**拷贝**（见 `messagesCopyOf`）：执行体会把它当自己的记忆长下去。
 */
export interface AgentDefinitionRead {
  readonly definition: AgentDefinition;
  /** 这条定义里的提示词（`agents/<id>.json` 的 `messages`）；盘上没写这一格就是空的一份 */
  readonly messages: AgentNS.Message[];
}

export class Definitions {
  /**
   * 一条定义的两半按 id 存在同一个格上：`definition` 是折出来的那几格（模型解析、四维权限、模块
   * 认领的那几格读它），`document` 是文件本身（客户端的编辑器读它）。
   *
   * 两半**必须成对换**：只换折出来的那几格，编辑器就拿着一份旧的文档去存，用户没看见的那几格被无声
   * 删掉；只换文档，运行期就按旧值接着跑。放在同一个格上之后，「成对」不再是一句要记住的约定 ——
   * 一个 `delete` / 一个 `set` 就是一条定义进出的全部。
   */
  private entries = new Map<string, DefinitionEntry>();

  /**
   * 上一趟点名过的未知格，按文件：`<文件>` → 那一份里已经点过的格。同一份文件的同一个格只说一次
   *（`refresh()` 在每一次会话唤醒时读同一个文件，每趟一句就等于没有，§18.3「一句刷满屏」）。
   */
  private unknownSaid = new Map<string, ReadonlySet<string>>();

  constructor(private readonly app: DefinitionsDeps) {}

  /**
   * 读整个目录，整份替换上一次的那一份。目录不在时当作「这台宿主没有定义」，不是错：
   * 一份新建的数据根本来就没有 `agents/`。
   * 表上的键就是文件名（`readOne` 那一处定的：自称的 id 与文件名对不上按坏文件跳过），于是这里按哪
   * 一格登记都不必再想 —— 换个写法（比如按文档自称的 id）就会与按 id 现读的 `refresh()` 分家。
   * 这里会出什么错：把目录读失败当成空目录，权限不对时定义会静默地一条都没有。
   */
  async load(): Promise<void> {
    const reads = await readDir(
      this.app.paths.agentsDir,
      this.app.rows.claims("definition"),
      this.app.log,
      this.unknownSaid,
    );
    const entries = new Map<string, DefinitionEntry>();
    for (const read of reads) entries.set(read.definition.id, read);
    this.entries = entries;
  }

  get(id: string): AgentDefinition | undefined {
    return this.entries.get(id)?.definition;
  }

  /**
   * 只读**一条**：按 id 读 `<数据根>/agents/<id>.json` 那一个文件，把表里这一条换成盘上这一刻那一份，
   * 交回 {@link AgentDefinitionRead}（折出来的那几格 + 一份提示词拷贝）。读不出来就交回 `undefined`，
   * 那一条从表里退场。文件不在不记那一句（常态），坏文件、没权限记一句（那是「盘上有一份而读不懂」）。
   *
   * **为什么是一条而不是整目录**（{@link load}）：唤醒一段会话只需要它自己那条定义，而整目录重读
   * 会替别的会话做主 —— 目录里任何一条此刻读不出来（用户正在编辑器里改、文件写了一半），它都会从
   * 表里消失（`readOne` 记一句就跳过），紧接着的一段唤醒于是按「定义不在」处置：那一段权限变
   * `DENY_ALL`、提示词为空，而界面上一切正常。旧版从没有过这个形状：每段会话唤醒只读自己那一个文件
   *（`reference/agents/packages/host/src/modules/config/agents.ts:64-68`）。
   *
   * 读不出来时只动这一个 id：表里删掉的就是 `id` 这一格，别的条目一个字节不动。
   * 拿上一份顶上是不行的 —— 那就是「界面上写着已保存、模型那边还是旧的」，而用户看不出为什么改不动。
   *
   * 文档自称的 id 与文件名对不上时同样按「不在」处置，而这一判不在这一处：它在 `readOne` 里，
   * `load()` 走的是同一处，两个读口对同一个坏文件因此只有一个答案（写口 `write()` 拒的也是这种
   * 文件，它只可能是手改出来的）。
   */
  async refresh(id: string): Promise<AgentDefinitionRead | undefined> {
    // 名字不成立就谈不上「这一条」：也不拿它去拼路径（`isAgentId` 与写口同一份判据，`..` 会走出目录）
    if (!isAgentId(id)) return undefined;
    // 文件不在不记那一句：会话行指着一个已经被删掉或从没建过的 id 是常态。坏文件照记（见 `readOne`）
    const read = await readOne(
      join(this.app.paths.agentsDir, `${id}.json`),
      this.app.rows.claims("definition"),
      this.app.log,
      true,
      this.unknownSaid,
    );
    if (read === undefined) {
      this.entries.delete(id);
      return undefined;
    }
    this.entries.set(id, read);
    return { definition: read.definition, messages: messagesCopyOf(read.document.messages) };
  }

  /**
   * 表里那几条，次序按文件名（`<id>.json`）。
   *
   * 为什么在这里排一次：`load()` 读整目录时已经按文件名排过一遍，但 `refresh()` 现读的是单个 id ——
   * 一条表里还没有的定义（手建进目录的、或者启动之后才写进去的）由 `Map.set` 追加到表尾，此后的
   * 次序就不再是文件名了。排序放在这里而不是 `load()` 里：`load()` 的语义（整目录重读、整份替换）
   * 不动，而每一处交出去的次序都稳定，同一份目录两次列出来的先后因此可比。
   * 键是 `<id>.json` 而不是 id：`readDir` 排的是文件名，两者在「`a` 与 `a-b`」这种 id 上答案不同
   * （`a-b.json` 在 `a.json` 之前，而 `a` 在 `a-b` 之前）。
   */
  list(): AgentDefinition[] {
    return byFileName(this.entries).map(([, entry]) => entry.definition);
  }

  /**
   * 这条定义里的提示词（`agents/<id>.json` 的 `messages`），一份**拷贝**；这一条不在就是空的一份。
   *
   * 读者是 `Sessions.create`：一段会话在建行那一刻把这几条逐条落进**它自己的历史**
   *（`session/prompt.ts`）。它读的是表里这一份，也就是最近一次 `load()` / `refresh()` 读回来的那一份 ——
   * 建行是同步的，而现读盘的那条路在 {@link refresh}。
   *
   * 为什么不在造执行体那一刻再读一次盘：那正是这一笔改掉的那件事。头部属于这一段的历史，不属于那份
   * 定义文件此刻的内容 —— 改定义只影响此后新开的会话。
   */
  promptOf(id: string): AgentNS.Message[] {
    return messagesCopyOf(this.entries.get(id)?.document.messages);
  }

  /**
   * 一条定义的整份文档（**副本**）。这一条不在（含读坏了被跳过）就是 `undefined`。
   * 交副本的理由与 `Config.read()` 同一句：调用方拿它摊给出参、拼补丁都行，改它不会改到内存这一份。
   */
  document(id: string): Record<string, unknown> | undefined {
    const document = this.entries.get(id)?.document;
    return document === undefined ? undefined : copyOf(document);
  }

  /** 整个目录的整份文档（副本），次序与 `list()` 一致（按文件名） */
  documents(): Record<string, unknown>[] {
    return byFileName(this.entries).map(([, entry]) => copyOf(entry.document));
  }

  /**
   * 每一条的 id 与它那份文档，次序与 `list()` 一致。**不拷贝**：读的人只读，改它就把内存这一份
   * 与盘上那份分家了。
   *
   * 读者是子代理那一域（`subagents/SubAgentSource.ts`）：`agents/` 里带 `function` 的那几份同时是一把
   * 可被委派的工具，而判据（`subAgentOf`）在那一边 —— 这一处只把这一趟读进来的文档交出去，同一个目录
   * 因此只有一处读盘（旧版 `agents/` 不是子代理的来源，`discovery.ts:100-104`；新树里
   * `config.agents.*` 写出来的定义也能当工具，这一格就是那件事的读口）。
   */
  documentEntries(): Array<{ readonly id: string; readonly document: Record<string, unknown> }> {
    return byFileName(this.entries).map(([id, entry]) => ({ id, document: entry.document }));
  }

  /**
   * **唯一的写口**：把这一份文档写到 `<数据根>/agents/<id>.json`（`undefined` 就是删掉这一份），
   * 然后把目录**整份重读**一遍。
   *
   * 重读是这一笔的一半：运行期读的正是表里那几格（模型解析、权限、模块认领的那几格都由装配现读），
   * 只写盘不重读，客户端的界面说「已保存」而这一段会话还是按旧值跑。唤醒与一次性会话那两路不靠
   * 这一趟 —— 它们自己用 {@link refresh} 现读指名的那一条。
   *
   * **与盘上那一份逐字相同就不写盘**（比之前先抹掉 `updatedAt`：它是这一次写盘的瞬时，带着它比，
   * 任何一次保存都算改过）。同一条幂等判据在 `bootstrap.ts` 的出厂同步与 `Config.patch()` 各有一份，
   * 理由也一样：用户把同一格又存一次不该改文件的时间戳，也不该让盯着这份文件的进程以为有人在改它。
   *
   * 交回写完之后的那一份（删掉的交回 `undefined`）：客户端拿到的是新的一份，不必自己叠补丁。
   *
   * 落盘复用 `bootstrap.ts` 的 `writeJsonFile`（临时文件 + `rename`）：全仓只有那一份「原子写一个
   * JSON」。写进去的那一份一律盖上这一代的印记（`"version": 2`，`app/generation.ts`）—— 写进来的
   * 文档带不带那一格都一样：这一代写出去的定义文件，说的是这一代。
   *
   * 这里会出什么错：`id` 不成立当文件名（能走出目录）、文档里的 `id` 与文件名的 `id` 不是同一个
   * （此后指名要它的人按 id 找不到它，而文件本身看着好好的）—— 两种都拒在写盘之前。
   */
  async write(id: string, document: Record<string, unknown>): Promise<Record<string, unknown>>;
  async write(id: string, document: undefined): Promise<undefined>;
  async write(
    id: string,
    document: Record<string, unknown> | undefined,
  ): Promise<Record<string, unknown> | undefined> {
    if (!isAgentId(id)) {
      throw new HostError(
        "invalid-params",
        "agent-id-invalid",
        `「${id}」不能当助手定义的 id：id 同时是文件名（agents/<id>.json），只能有字母、数字、点、下划线与连字符，且不能用点、下划线、连字符开头`,
        { entity: "agentDefinition", agentDefinitionId: id },
      );
    }

    const file = join(this.app.paths.agentsDir, `${id}.json`);

    if (document === undefined) {
      // 本来就没有这一份也算删掉了（旧版 `EntityRepository.delete` 同一条：只有 ENOENT 可以当
      // 「已经没有了」；「这一条在不在」是调用方进门那一判的事）
      await rm(file, { force: true });
      await this.load();
      return undefined;
    }

    if (textOf(document.id) !== id) {
      throw new HostError(
        "invalid-params",
        "agent-id-mismatch",
        `这一份定义自称「${String(document.id)}」，却写到了「${id}」这个文件名上：文件里的 id 与文件名是同一件事`,
        { entity: "agentDefinition", agentDefinitionId: id },
      );
    }

    const before = this.entries.get(id)?.document;
    if (before !== undefined && withoutUpdatedAt(before) === withoutUpdatedAt(document)) {
      return copyOf(before);
    }

    await writeJsonFile(file, stamped(document));
    await this.load();
    return this.document(id) ?? copyOf(document);
  }
}

/**
 * 一条定义的两半：折出来的那几格与盘上那一份文档本身。`readOne` 一次读盘同时交回这两样，`Definitions`
 * 的表就是按 id 排好的这一组。
 */
interface DefinitionEntry {
  readonly definition: AgentDefinition;
  readonly document: Record<string, unknown>;
}

/**
 * 按 `<id>.json` 排一遍，与 `readDir` 排的是同一把键（默认的 UTF-16 码位序，不走 locale ——
 * `localeCompare` 的次序随环境变，同一份目录在两台机器上就会列成两个次序）。
 */
function byFileName<T>(rows: ReadonlyMap<string, T>): Array<[string, T]> {
  const fileName = (id: string): string => `${id}.json`;
  return [...rows.entries()].sort(([a], [b]) => {
    const left = fileName(a);
    const right = fileName(b);
    return left < right ? -1 : left > right ? 1 : 0;
  });
}

/**
 * 读一个目录，按文件名排一遍（同一份目录两次读进来给出同一个次序，`list()` 的结果因此可比）。
 * 目录不在就是「这个目录里没有定义」，不是错：一份新建的数据根本来就没有 `sub-agents/`。
 */
async function readDir(
  dir: string,
  claims: readonly RowCells[],
  log: Log,
  unknownSaid: Map<string, ReadonlySet<string>>,
): Promise<DefinitionEntry[]> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw cause;
  }

  const reads: DefinitionEntry[] = [];
  for (const name of names.sort()) {
    if (!name.endsWith(".json")) continue;
    const read = await readOne(join(dir, name), claims, log, false, unknownSaid);
    if (read !== undefined) reads.push(read);
  }
  return reads;
}

/**
 * 这一份文件里谁也不认的那几格：不删、不改写，但点名一句（`TRD.md` §4.3 末句那一口径；设置的
 * 未知键同一条，`settings/Settings.ts` 的 `reportUnknown`）。
 *
 * 认的是 {@link DEFINITION_FIELDS} 与认领方那几格（`fileKey` 点上那一段）。认领表里没装的模块，它
 * 那一格这里也不认 —— 那正是 §4.2「不装哪个模块、它那几格就不存在」在文件上的样子。
 *
 * 同一个文件的同一个格只说一次：`refresh()` 在每一次会话唤醒时读同一个文件，每趟说一句就等于没有
 *（§18.3「一句刷满屏」）。那一格从文件里没了就把它忘掉，之后再加回来会再说一次。
 */
function reportUnknownFields(
  raw: Record<string, unknown>,
  file: string,
  claims: readonly RowCells[],
  log: Log,
  unknownSaid: Map<string, ReadonlySet<string>>,
): void {
  const known = new Set<string>([
    ...DEFINITION_FIELDS,
    ...claims
      .map((cells) => cells.fileKey?.split(".")[0])
      .filter((key): key is string => key !== undefined),
  ]);
  const keys = Object.keys(raw).filter((key) => !known.has(key));
  const previous = unknownSaid.get(file) ?? new Set<string>();
  for (const key of keys) {
    if (previous.has(key)) continue;
    log.warn(`Cannot read ${key} of "${file}": unknown field, ignored`);
  }
  unknownSaid.set(file, new Set(keys));
}

/**
 * 一个定义文件：读不出来就记一句并跳过。
 * 名字就是文件名（`agents/<id>.json` 的 `<id>`）：文件里写了 `id` 而它与文件名不同时，这份文件按坏
 * 文件跳过 —— 否则指名要它的人永远找不到它，而表里会多出一条没文件叫它的条目。少了这一格就用文件名
 * 顶上（盘上那一份只是没写名字，不是自称另一个名字）。
 *
 * 「顶上」落在**交回的那份文档本身**上（下面 `document` 那一格）：`document.id` 就是文件名。它不是
 * 「读的时候宽容一下」—— 写口 `write()` 在落盘之前拿 `document.id` 与文件名比（`agent-id-mismatch`），
 * 交出去的文档里没有 `id`，编辑器读得出来而一个字节都存不回去（`String(undefined)` 与文件名永远不
 * 相等），那是个闭环错误。这一处是唯一的那一判：`load()` 与 `refresh()` 两个读口都从这里过，所以
 * 「按文件名顶」只在这一处，不分成两处各自的宽容。
 *
 * 交回两份：折出来的那几格与整份文档本身（两种读的人见文件头）。两个读盘的口共用它：整目录的
 * `load()` 与一条的 `refresh()`。
 *
 * `missingIsSilent` 只管一种情形：文件不在（ENOENT）。整目录那一趟不需要它 —— 文件名来自 `readdir`，
 * 那里的 ENOENT 只可能是读到一半被删的竞态，值得记一句；而按 id 现读时「这个 id 没有文件」是常态
 * （会话行指着一个删掉了的定义、一条一次性调用拿了一个写着却从没建过的 id），旧版对它一个字也不
 * 记（`reference/agents/packages/sdk/src/shared/EntityRepository.ts:88-96`：`read()` 只把文件不在
 * 答成 `null`，`list()` 才报读不出来的那一条）。坏文件、没权限照记 —— 那是「盘上有一份而读不懂」
 * 的事实，不是「没有这一条」。
 *
 * 那一袋扩展格由 `definitionExtOf` 按认领表读（入参 `claims`）：这一份文件里因此一个模块的键名都
 * 不出现，而不装哪个模块、它那一格就真的不在（§4.2）。谁也不认的那几格由 {@link reportUnknownFields}
 * 点一句名（不删、不改写：这仍然是一份读得进去的文件）。
 */
async function readOne(
  file: string,
  claims: readonly RowCells[],
  log: Log,
  missingIsSilent = false,
  unknownSaid: Map<string, ReadonlySet<string>> = new Map(),
): Promise<DefinitionEntry | undefined> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(file, "utf8"));
  } catch (cause) {
    const silent = missingIsSilent && (cause as NodeJS.ErrnoException).code === "ENOENT";
    if (!silent) log.warn(`Cannot read agent definition "${file}": ${describe(cause)}`);
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    log.warn(`Cannot read agent definition "${file}": it is not a JSON object`);
    return undefined;
  }

  const raw = asRecord(parsed);
  // 数据根里的定义文件只由这一代写，所以 `"version": 2` 缺了同样是别人放进来的（`app/generation.ts`）：
  // 拒读。与「坏了」同一个出口（记一句、跳过这一条）—— 一份旧代的文件兼不得台，但也不该把整张
  // 名单拖下去（那一条定义不在，指名要它的会话按「定义不在」处置）。
  const foreign = ownGenerationProblem(raw, file);
  if (foreign !== null) {
    log.warn(foreign);
    return undefined;
  }
  const name = basename(file, ".json");
  const self = textOf(raw.id);
  /**
   * 标识就是文件名，这一条判据只有这一处 —— 两个读口（整目录的 `load()` 与一条的 `refresh()`）同一条。
   *
   * 文档自称的 id 与文件名对不上时按**坏文件**处置（记一句、跳过），与「JSON 坏了」「读不出来」同
   * 一级：这种文件只可能是手改出来的 —— 写口 `write()` 在落盘之前就拒掉了（`agent-id-mismatch`）。
   * 这里跟它同一个口径：一份按文件名叫 `foo` 而自称 `bar` 的文件，若按自称登记，表里就会多出一条
   * 没有任何文件叫它 `bar` 的条目（`list()` 列出它、编辑器拿它去存又落在 `foo.json`、子代理把它当
   * 一个名叫 `bar` 的助手），而按 id 现读那条路又说「没有这一条」—— 同一份盘两个答案。
   *
   * 少了 `id` 那一格是另一件事：文件名顶上。盘上那一份没写名字，不等于它自称另一个名字。
   */
  if (self !== undefined && self !== name) {
    log.warn(
      `Cannot read agent definition "${file}": it calls itself "${self}", while a definition's id is its file name "${name}" (agents/<id>.json)`,
    );
    return undefined;
  }
  const id = name;
  reportUnknownFields(raw, file, claims, log, unknownSaid);
  const row: AgentDefinitionRow = {
    id,
    modelId: textOf(raw.modelId) ?? null,
    permissions: permissionsOf(raw.permissions, `${file}`, log),
    // 扩展格由认领方读：老文件里那几格（认领方自己的键）照旧读得出来，一个字不用改文件；
    // 不装那个模块就没有那一格（§4.2）
    ext: definitionExtOf(raw, claims, file, log),
  };
  return {
    definition: agentDefinitionWireRowOf(claims, row),
    // `id` 已经补在文档上（盘上那一份没写名字）：这就是上面那一段说的「文件名顶上」—— 读出来的
    // 一份与写回去的那一份是同一个 id，`write()` 那条判据（它是防「改了文件名而没改 id」的）因此
    // 照旧，而读→写能原样往返
    document: { id, ...raw },
  };
}

/**
 * 抹掉 `updatedAt` 之后的那一份文本：它是写盘那一刻的事实，不参与「这一次改了没有」这一判。
 * 逐字比（`JSON.stringify`）就够 —— 定义是纯数据、没有函数与循环引用，键序由合并那一步定
 * （`{ ...当前, ...change }` 只覆盖已有的键，位置不变；旧版同一处判据，`agents.ts:29-34`）。
 */
function withoutUpdatedAt(document: Record<string, unknown>): string {
  const { updatedAt: _updatedAt, ...rest } = document;
  return JSON.stringify(rest);
}

/** 深拷贝一份文档：`document()` / `documents()` 交出去的那份不许被改动（改它不会写盘，只会让内存
 * 这一份与盘上那份悄悄分家）。走 JSON 一圈，与 `Config.read()` 的 `copyOf` 同一个手法。 */
function copyOf(document: Record<string, unknown>): Record<string, unknown> {
  return JSON.parse(JSON.stringify(document)) as Record<string, unknown>;
}

/**
 * 一条定义里的那几条提示词，拷贝一份交出去。
 *
 * 拷贝的理由：这几条要进会话的历史（`Sessions.create` 把它们逐条落库），交表里那一份出去，改它就
 * 改到了定义表上 —— 一段会话的长相于是会改掉另一个读者的读数。走 JSON 一圈，与 `copyOf` 同一个手法：
 * 这几条本来就是从文件里 `JSON.parse` 出来的纯数据。
 *
 * **拷的只是这几条，不拷整份文档**：要的只有这几条，为了它们把整份文档（`function.parameters`
 * 那棵 schema、名字、描述、时间戳）一起深拷一遍是白拷 —— 那几格这一趟一个字都用不上。
 * 读法仍是 `messagesOf` 那一处（`fields.ts`），这里只加拷贝：两处各写一套读法的话，
 * 「盘上写得出、会话里读不出来」这类分叉就没人能查。
 */
function messagesCopyOf(value: unknown): AgentNS.Message[] {
  const messages = messagesOf(value);
  return messages.length === 0 ? [] : (JSON.parse(JSON.stringify(messages)) as AgentNS.Message[]);
}
