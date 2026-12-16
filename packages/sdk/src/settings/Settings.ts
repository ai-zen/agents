/**
 * 设置这一域（`TRD.md` §18）：一份内置设置对象、一张登记表、一份 `settings.json`、一条写口。
 *
 * 这一份只管**偏好**（改了就生效、不改变什么实体）。模型、端点、图片模型是实体，另有落点（§18.6）；会话上
 * 那几格是会话自己的字段。
 *
 * 三件与旧的那一格（`config/Config.ts` 的偏好那半边）不一样的：
 *
 * 1. **默认值写在登记那一处**（{@link SettingEntry.default}），不落用户文件；文件里只有用户改过的值。
 *    读一格是 {@link Settings.read} —— 交回的永远是覆盖后的值，读的地方不再兜一个默认。
 * 2. **没登记的键读不到**：问一格没有主人的设置是装配错，当场抛（要读的那一格要么有人登记，要么它不存在）。
 * 3. **写回只动那一格**（{@link jsonc}）：注释、空行、缩进、键序一个字节不变；恢复默认是**删**那一格。
 *
 * 这里会出什么错：把某一格的缺省在别处再写一遍（于是用户读到的是这个数、实际跑的是那个数）；把
 * `settings.json` 读成「什么形状都收」（一格写坏了整份作废，用户改对之前别的格也读不到）；或者把写口
 * 做成「整份重写」——那样用户手写的注释与这一版还不认识的键会在一次保存里全没。
 */
import { DEFAULT_ABORTED_TOOL_ROUND_REASON } from "@ai-zen/agents-core";
import type { AbortedMessageStrategy, AbortedToolRoundStrategy } from "@ai-zen/agents-core";

import { describe } from "../app/document.js";
import type { Log } from "../app/ports.js";
import type { RecordUndo } from "../app/scope.js";
import { HostError } from "../link/hostError.js";
import {
  memberOf,
  parseJsonc,
  withMemberAdded,
  withMemberRemoved,
  withValueIn,
  type JsoncNode,
} from "./jsonc.js";

/**
 * `settings.json` 那个读写口：**交的是那份文本**，不是解析好的对象（`TRD.md` §18.3）。
 *
 * 为什么不让装配方解析：这一域要保住注释与排版，解析只能由它自己做（{@link jsonc}）；端口一解析，
 * 那份文本就再也回不来了。文件不在交回空串 —— 那不是坏文件（一份全新的数据根就没有这个文件）。
 */
export interface SettingsFile {
  read(): Promise<string>;
  write(text: string): Promise<void>;
}

/** 一格能收哪种值（界面按它挑控件：开关 / 数字 / 文本，有 `values` 就是下拉） */
export type SettingType = "boolean" | "number" | "string";

/**
 * 「这一格的候选从哪一张清单来」（`TRD.md` §18.4 的 `choices`）：默认项那五格不是从一列静态选项里挑，
 * 而是从**这一台宿主上此刻真有的那几样**里挑 —— 那是数据、不是登记，所以这一格只说是哪一张清单，
 * 客户端照那一张画「一列里挑一个」（今天的 `cli` 画的就是这一档）。
 *
 * 三张清单：助手定义（`agents`，`definitions.list`）、文本模型（`models`，`models.text.list`）、
 * 图片模型（`imageModels`，`models.image.list`）。
 */
export type SettingChoices = "agents" | "models" | "imageModels";

/**
 * 一格登记：键、类型、取值集合（或范围）、默认值、一句人话 —— 五样全部由这一格的主人给
 * （`TRD.md` §18.2）。
 *
 * `default` 写在代码里、不落用户文件：「没改过」与「改成默认值」因此分得开（前者文件里没有那一行）。
 */
export interface SettingEntry<T = unknown> {
  /** `settings.json` 的顶层键，也是过程入参里那个键 */
  readonly key: string;
  readonly type: SettingType;
  /** 取值集合：有它就不是自由输入 */
  readonly values?: readonly string[];
  /** 数字那一类的范围（最小 / 最大；不给那一头就是不限） */
  readonly range?: { readonly min?: number; readonly max?: number };
  /** 这一格的候选从哪一张清单来（默认项那五格有；别的格没有） */
  readonly choices?: SettingChoices;
  readonly default: T;
  /** 一句人话：界面那一行的说明（用户不该先去翻文档才知道这一格在做什么） */
  readonly label: string;
}

/** 线上那一行：登记的五样加上**现在的值**（覆盖后的值；`TRD.md` §18.4） */
export interface SettingRow {
  readonly key: string;
  readonly type: SettingType;
  readonly values?: string[];
  readonly range?: { readonly min?: number; readonly max?: number };
  readonly choices?: SettingChoices;
  readonly default: unknown;
  readonly label: string;
  readonly value: unknown;
}

/**
 * 中断策略三项：造执行体那一刻要的那一份。
 *
 * 三项一起交回，因为它们是同一件事的三个格子、去的也是同一个地方（`new Agent({...})` 的三个参数），
 * 分成三条读口只会让调用方把「读漏一条」写成一个不报错的缺格。
 *
 * 头两项是设置（登记里有它们）；第三项不是：它没有写口，由内核那一句兜着（旧版也不赋它）。
 */
export interface InterruptStrategies {
  /** 被中断的 assistant 消息留不留（出厂 `keep`：半截回答留在历史里） */
  readonly message: AbortedMessageStrategy;
  /** 被中断的工具轮整轮进不进历史（出厂 `fill`：整轮进出，服务端要 `tool_calls` 与结果配对） */
  readonly toolRound: AbortedToolRoundStrategy;
  /** `fill` 策略下补进去的那句原因（内核那一句，没有第二处来路会改它） */
  readonly toolRoundReason: string;
}

export class Settings {
  private readonly entries = new Map<string, SettingEntry>();
  private readonly values = new Map<string, unknown>();
  /** 盘上那一份，最近一次读或写之后的样子 */
  private text = "";
  /** 那一份的树（保住注释与排版）；文件不在、或者语法坏着时是 `undefined` */
  private tree: JsoncNode | undefined;
  /** 语法坏着（或者读不出来）时那一句：写口据此拒，句子与启动那一句同一条 */
  private broken: { readonly why: string } | undefined;
  /** 上一趟点名过的未知键：同一个键不重复说（重读挂在每一笔写入的尾巴上） */
  private unknownWarned: ReadonlySet<string> = new Set();
  /** 上一趟点名过的不合法值（键 → 写进去的样子）：同一个坏值不重复说，换了值再说 */
  private badWarned: ReadonlyMap<string, string> = new Map();

  /**
   * `at` 是那份文件在盘上叫什么（`paths.settingsFile`）：几句告警里都要能读出它来，用户才知道去改哪一份。
   */
  constructor(
    private readonly file: SettingsFile,
    private readonly at: string,
    private readonly log: Log,
    private readonly record?: RecordUndo,
  ) {}

  /**
   * 登记一格。装配期的一个动作（核心那几格在 `App` 构造那一刻、模块在 `install` 里）。
   *
   * 重键当场抛：一格只有一个主人 —— 两处登记同一格时，值取决于谁的登记后跑，先跑的那一处静默失效。
   * 登记的先后就是过程交回那份表里的次序（界面照这个次序长出来）。
   */
  register(entry: SettingEntry): void {
    if (this.entries.has(entry.key)) {
      throw new Error(`设置格「${entry.key}」被两处登记：一格只有一个主人`);
    }
    this.entries.set(entry.key, entry);
    this.values.set(entry.key, entry.default);
    // 登记发生在一颗插件装上的那一趟里，而读盘在那一趟之后（`App.start()`）：所以这一笔撤销时
    // 这一格还没被文件覆盖过，两张表里删掉这一格就是「没登记过」。
    // 这里会出什么错：只删 `entries` 不删 `values` —— 下一次有人登记同一个键，读到的是上一位留下的值
    this.record?.(() => {
      this.entries.delete(entry.key);
      this.values.delete(entry.key);
    });
  }

  /**
   * 读一格：覆盖后的值，缺省是登记里那个默认 —— 缺省只在登记这一处补。
   *
   * 没登记的键是装配错，当场抛：那一格要么有人登记，要么它不存在（`TRD.md` §18.1）。
   */
  read<T>(key: string): T {
    if (!this.entries.has(key)) {
      throw new Error(`设置格「${key}」没有主人：没有人登记的格读不到`);
    }
    return this.values.get(key) as T;
  }

  /** 整份表：登记的五样加每一格现在的值（`settings.get` 交回的就是它） */
  rows(): readonly SettingRow[] {
    return [...this.entries.values()].map((entry) => ({
      key: entry.key,
      type: entry.type,
      ...(entry.values === undefined ? {} : { values: [...entry.values] }),
      ...(entry.range === undefined ? {} : { range: entry.range }),
      ...(entry.choices === undefined ? {} : { choices: entry.choices }),
      default: entry.default,
      label: entry.label,
      value: this.values.get(entry.key),
    }));
  }

  /**
   * 读盘：`App.start()` 那一趟一次，以及写口写完之后的这一次重读。
   *
   * 三条路：文件不在（空串）→ 全都是默认值；语法不成立 → 按默认跑、记一句、文件一个字节不改；
   * 读得通 → 逐格取覆盖值，某一格不合法就那一格按默认并点名（别的格照旧）。
   */
  async load(): Promise<void> {
    let text: string;
    try {
      text = await this.file.read();
    } catch (cause) {
      this.markBroken(`Cannot read "${this.at}": ${describe(cause)}`);
      return;
    }
    this.text = text;

    if (text.trim() === "") {
      // 一份全新的数据根没有这个文件：不是坏文件，只是没有覆盖值
      this.tree = undefined;
      this.broken = undefined;
      this.resetValues();
      return;
    }

    const parsed = parseJsonc(text);
    if (!parsed.ok) {
      const { message, line, column } = parsed.error;
      this.markBroken(`Cannot read "${this.at}": ${message} (line ${line}, column ${column})`);
      return;
    }
    if (parsed.root.kind !== "object") {
      this.markBroken(`Cannot read "${this.at}": the document is a ${parsed.root.kind}, not a JSON object`);
      return;
    }

    this.tree = parsed.root;
    this.broken = undefined;
    this.apply(parsed.root);
  }

  /**
   * 写一格（`TRD.md` §18.4）：按登记校验 → 只把这一格写进文件 → 重读 → 交回整份的是调用方。
   *
   * 收到的值不合登记就拒，不写盘：校验在宿主这一侧（与旧的那一条用户决策同一条）。
   */
  async write(key: string, value: unknown): Promise<void> {
    const entry = this.entryOf(key);
    if (!accepts(entry, value)) {
      throw new HostError(
        "invalid-params",
        "input-invalid",
        `设置「${key}」收不下 ${shown(value)}：这一格${requirementOf(entry)}`,
        { entity: "setting", settingKey: key },
      );
    }
    await this.store(key, value);
  }

  /** 恢复默认：把那一格从文件里**删掉**（不是写一个默认值进去） */
  async reset(key: string): Promise<void> {
    this.entryOf(key);
    await this.store(key, undefined);
  }

  /** 语言那一格的标签；没配过是登记里那个默认（`en`） */
  get language(): string {
    return this.read<string>("language");
  }

  /** 自动起名：关不关 */
  get autoTitle(): boolean {
    return this.read<boolean>("autoTitle");
  }

  /** 一次工具调用交回给模型的正文上限（字符数） */
  get maxToolOutput(): number {
    return this.read<number>("maxToolOutput");
  }

  /** 默认助手（`defaultAgent`）；没指就是 `null` */
  get defaultAgent(): string | null {
    return idOf(this.read<string | null>("defaultAgent"));
  }

  /** 会话没有覆盖、定义也没有绑定时用它的那一台；没指就是 `null` */
  get defaultModel(): string | null {
    return idOf(this.read<string | null>("defaultModel"));
  }

  /** 点名画图时用哪一条图片模型；没指就是 `null` */
  get defaultImageModel(): string | null {
    return idOf(this.read<string | null>("defaultImageModel"));
  }

  /** 起名那一趟点名的模型 id；没指就是 `null`（按三级解析落到全局默认） */
  get namingModel(): string | null {
    return idOf(this.read<string | null>("namingModel"));
  }

  /** 中断策略三项：两项是设置，第三项是内核那一句（见 {@link InterruptStrategies}） */
  interruptStrategies(): InterruptStrategies {
    return {
      message: this.read<AbortedMessageStrategy>("abortedMessageStrategy"),
      toolRound: this.read<AbortedToolRoundStrategy>("abortedToolRoundStrategy"),
      toolRoundReason: DEFAULT_ABORTED_TOOL_ROUND_REASON,
    };
  }

  /** 这一格的登记；没登记过就是调用方写错了键（装配错，不是入参错） */
  private entryOf(key: string): SettingEntry {
    const entry = this.entries.get(key);
    if (entry === undefined) {
      throw new Error(`设置格「${key}」没有主人：要写的那一格要么有人登记，要么它不存在`);
    }
    return entry;
  }

  /**
   * 只把这一格写进文件（`value` 给 `undefined` 就是删那一格）。
   *
   * 语法坏着的时候拒：要往一份结构不成立的文件里插字节，就是替它猜结构；句子与启动那一句同一条
   * （同一个文件、同一个错），先修文件。
   */
  private async store(key: string, value: unknown): Promise<void> {
    if (this.broken !== undefined) {
      throw new HostError(
        "invalid-params",
        "config-unreadable",
        `这一次一个字都没写：${this.broken.why}`,
      );
    }

    const member = this.tree === undefined ? undefined : memberOf(this.tree, key);
    let next: string;
    if (value === undefined) {
      // 删一格：文件里本来就没有它 → 这一笔什么都没改
      if (member === undefined) return;
      next = withMemberRemoved(this.text, member);
    } else if (member !== undefined) {
      next = withValueIn(this.text, member, value);
    } else if (this.tree === undefined) {
      // 还没有那一份（没有这个文件、或者它是空白的）：起一份只写这一格的
      next = `{\n  ${JSON.stringify(key)}: ${JSON.stringify(value)}\n}\n`;
    } else {
      next = withMemberAdded(this.text, this.tree, key, value);
    }

    if (next === this.text) return;
    await this.file.write(next);
    await this.load();
  }

  /** 语法读不通（或者读不出来）：按默认跑、记一句、文件一个字节不改 */
  private markBroken(why: string): void {
    this.tree = undefined;
    this.broken = { why };
    this.resetValues();
    this.log.error(why);
  }

  /** 每一格回到登记里的默认值（文件不在、读不通、或者刚换过一份文件时） */
  private resetValues(): void {
    for (const entry of this.entries.values()) this.values.set(entry.key, entry.default);
  }

  /**
   * 把文件里那份逐格读进来：认得的取覆盖值，不认得的那一格按默认并点名，谁也不认的键留着不动、点名一次。
   *
   * 逐格处置而不是整份作废：一格写坏了不该让别的格跟着读不到（`TRD.md` §18.5 第二条）。
   */
  private apply(root: JsoncNode): void {
    this.resetValues();
    const unknown: string[] = [];

    for (const member of root.members) {
      const entry = this.entries.get(member.key);
      if (entry === undefined) {
        unknown.push(member.key);
        continue;
      }
      const value = member.value.value;
      if (accepts(entry, value)) {
        this.values.set(entry.key, value);
        continue;
      }
      this.reportBad(entry, member.value);
    }

    this.reportUnknown(unknown);
  }

  /** 某一格的值不合法：那一格按默认生效，点名是哪一格（同一个坏值只说一次） */
  private reportBad(entry: SettingEntry, value: JsoncNode): void {
    const raw = this.text.slice(value.start, value.end);
    if (this.badWarned.get(entry.key) === raw) return;
    this.badWarned = new Map(this.badWarned).set(entry.key, raw);
    this.log.warn(
      `Cannot use ${entry.key} of "${this.at}": this setting${requirementInLog(entry)}, so its default is in force (wrote ${raw})`,
    );
  }

  /** 谁也不认的键：不删、不改写，但点名一句（同一个键只说一次） */
  private reportUnknown(keys: readonly string[]): void {
    for (const key of keys) {
      if (this.unknownWarned.has(key)) continue;
      this.log.warn(`Cannot read ${key} of "${this.at}": unknown field, ignored`);
    }
    this.unknownWarned = new Set(keys);
  }
}

/** 那一格写得对不对：类型照登记；有取值集合就得是其中一条；数字要落在范围里（`null` 不是任何一种类型的值） */
function accepts(entry: SettingEntry, value: unknown): boolean {
  if (entry.type === "boolean") return typeof value === "boolean";
  if (entry.type === "number") return withinRange(entry, value);
  if (typeof value !== "string") return false;
  return entry.values === undefined || entry.values.includes(value);
}

/** 一个数落在这一格那个范围里没有（不给范围就是任何有限数） */
function withinRange(entry: SettingEntry, value: unknown): boolean {
  if (typeof value !== "number" || !Number.isFinite(value)) return false;
  const { min, max } = entry.range ?? {};
  if (min !== undefined && value < min) return false;
  if (max !== undefined && value > max) return false;
  return true;
}

/** 那一格收什么（成品句子里的那半句，中文；拒的时候给人看） */
function requirementOf(entry: SettingEntry): string {
  if (entry.type === "boolean") return "只能收 true 或 false";
  if (entry.type === "number") return `得是一个数${rangeOf(entry)}`;
  if (entry.values !== undefined) return `只能收 ${entry.values.join("、")} 之一`;
  return "得是一句话（字符串）";
}

/** 同一句话写在告警里（英文，`TRD.md` A.3：日志给开发者与日志聚合看） */
function requirementInLog(entry: SettingEntry): string {
  if (entry.type === "boolean") return " must be true or false";
  if (entry.type === "number") return ` must be a number${rangeInLog(entry)}`;
  if (entry.values !== undefined) return ` must be one of ${entry.values.join(", ")}`;
  return " must be a string";
}

/** 范围那半句（中文）：那一头没给就不说 */
function rangeOf(entry: SettingEntry): string {
  const { min, max } = entry.range ?? {};
  if (min !== undefined && max !== undefined) return `，在 ${min} 与 ${max} 之间`;
  if (min !== undefined) return `，不小于 ${min}`;
  if (max !== undefined) return `，不大于 ${max}`;
  return "";
}

/** 同上（英文） */
function rangeInLog(entry: SettingEntry): string {
  const { min, max } = entry.range ?? {};
  if (min !== undefined && max !== undefined) return ` between ${min} and ${max}`;
  if (min !== undefined) return ` of at least ${min}`;
  if (max !== undefined) return ` of at most ${max}`;
  return "";
}

/** 写进去的那个值长什么样（点名用；一份 JSON 文本，不截断） */
function shown(value: unknown): string {
  return JSON.stringify(value) ?? String(value);
}

/**
 * 一处 `` `defaultAgent` `` 这样的 id：空串与 `null` 都是「没指」。
 *
 * 空串不是一格的值（用户清掉那一格时我们删的是那一行），但它可能是手写进去的：写口收字符串、不收空串
 * 这一层判定不在这里 —— 让读的人各写一遍「空串算不算」迟早有一处算成「有一条 id 是空串的定义」。
 */
function idOf(value: string | null): string | null {
  return value === null || value === "" ? null : value;
}
