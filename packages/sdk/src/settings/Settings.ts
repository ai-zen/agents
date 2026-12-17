/**
 * 设置这一域（`TRD.md` §18）：一份内置设置对象、一张登记表、两份 `settings.json`、一条写口。
 *
 * 这一份只管**偏好**（改了就生效、不改变什么实体）。模型、端点、图片模型是实体，另有落点（§18.6）；会话上
 * 那几格是会话自己的字段。
 *
 * **两层**（施工单 `.ai-zen/pm-reports/project-settings-plan.md`）：数据根那一份（`<数据根>/v2/settings.json`，
 * `paths.settingsFile`）与项目那一份（`<项目>/.ai-zen/settings.json`，`settings/file.ts` 的
 * `projectSettingsFile`）。合并**按格**：项目有那一格就用它、否则数据根那一份、否则登记里的默认 ——
 * **项目赢**。文件不在就是没有这一层（不建、不报错）。哪一层给了这一格由 {@link SettingRow.layer} 说。
 *
 * 三件与旧的那一格（`config/Config.ts` 的偏好那半边）不一样的：
 *
 * 1. **默认值写在登记那一处**（{@link SettingEntry.default}），不落用户文件；文件里只有用户改过的值。
 *    读一格是 {@link Settings.read} / {@link SettingsScope.read} —— 交回的永远是合成后的值，读的地方不再
 *    兜一个默认。
 * 2. **没登记的键读不到**：问一格没有主人的设置是装配错，当场抛（要读的那一格要么有人登记，要么它不存在）。
 * 3. **写回只动那一格**（{@link jsonc}）：注释、空行、缩进、键序一个字节不变；恢复默认是**删**那一格。
 *    写口只碰**目标那一层**：写项目那一层就只改项目那一份，数据根那一份一个字节不动。
 *
 * 这里会出什么错：把某一格的缺省在别处再写一遍（于是用户读到的是这个数、实际跑的是那个数）；把
 * `settings.json` 读成「什么形状都收」（一格写坏了整份作废，用户改对之前别的格也读不到）；或者把写口
 * 做成「整份重写」——那样用户手写的注释与这一版还不认识的键会在一次保存里全没。
 * 两层带来的两条：把「项目那一份坏了」当成「数据根那一份也坏了」（一整台宿主的设置跟着失效，而那是
 * 每个项目各一份的文件）；或者把「没有项目语境」的读法做成悄悄读项目那一份（宿主启动那一趟的全局读
 * 于是变成跟着某个目录走）。
 */
import { resolve } from "node:path";

import { DEFAULT_ABORTED_TOOL_ROUND_REASON } from "@ai-zen/agents-core";
import type { AbortedMessageStrategy, AbortedToolRoundStrategy } from "@ai-zen/agents-core";

import { describe } from "../app/document.js";
import type { Log } from "../app/ports.js";
import type { RecordUndo } from "../app/scope.js";
import { HostError } from "../link/hostError.js";
import { projectSettingsFile, settingsFileAt } from "./file.js";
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

/**
 * 一格的值来自哪一层（`settings.get` 出参那一格 `layer`）：
 *
 * - `workspace`：项目那一份 `<项目>/.ai-zen/settings.json` 有这一格；
 * - `user`：数据根那一份 `<数据根>/v2/settings.json` 有这一格（项目那一份没有）；
 * - `default`：两份都没有，值是登记里那个默认。
 */
export type SettingLayer = "workspace" | "user" | "default";

/**
 * 线上那一行的前几格：登记的五样加上**现在的值**（`TRD.md` §18.4）。
 *
 * 线上交回的每一行都是 {@link SettingRowWithLayer}（在它上面多一格 `layer`）。为什么分两份：`cli`
 * 那一仓这一版从 SDK import 的 `SettingRow` 就是这一副（它自己的用例台面按这几格造行），而这一笔
 * 不许动那一仓 —— 那一格在 SDK 交出去的类型上因此放在另一份里，而不是给这一份添一个可选的格。
 */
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
 * 线上那一行**带层**的那一份（`settings.get` / `settings.set` 交回的每一行都是它）：`SettingRow` 的
 * 几格加上这一行的值来自哪一层。
 */
export interface SettingRowWithLayer extends SettingRow {
  /** 这一格的值来自哪一层：项目那一份 → 数据根那一份 → 登记里的默认 */
  readonly layer: SettingLayer;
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

/**
 * 读设置的口：**数据根那一层**（`Settings` 自己）与**某个项目那一层的合成**（{@link SettingsScope}）是
 * 同一副形状。
 *
 * 为什么要有这一格：会话、工具、插件读设置的地方拿的是「这一次处境下的那一份」—— 有项目语境的拿
 * 项目那一层合成的结果，没有的（宿主启动那一趟的全局读、`paths` 那一层）拿数据根那一层。两处读的是
 * 同一组格（语言、自动起名、工具输出上限、中断策略两项、五个默认项），形状有差的话，同一格在两条
 * 路上会各写一遍。
 */
export interface SettingsView {
  read<T>(key: string): T;
  readonly language: string;
  readonly autoTitle: boolean;
  readonly maxToolOutput: number;
  readonly defaultAgent: string | null;
  readonly defaultModel: string | null;
  readonly defaultImageModel: string | null;
  readonly namingModel: string | null;
  interruptStrategies(): InterruptStrategies;
}

/**
 * 两条读口共用的那一半：具名那几格的算式只写一遍（`language` 那七格与中断策略三项）。
 *
 * `read` 由两条路各自给 —— 数据根那一层看一份文件，项目那一层看合成结果（项目 → 数据根 → 默认）。
 */
abstract class SettingsReads implements SettingsView {
  abstract read<T>(key: string): T;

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
}

/**
 * 一层 `settings.json`（`TRD.md` §18.3）：数据根那一份与每个项目那一份是同一个形状。
 *
 * 一层一本账：那一份的文本与树（保住注释与排版）、这一层真正生效的覆盖值、这一层点过名的未知键与
 * 坏值、以及语法坏着时那一句。为什么不合成一本：未知键那一句与坏文件那一句都**按文件**各说一次
 * —— 共用一个集合的话，项目那一层点过名的键会把数据根那一层的同一个键吞掉（反过来也一样），而用户
 * 手里的两份文件是两份要改的东西。
 *
 * 这里会出什么错：把两层读进同一棵树（写回时按另一份的排版改这一份）；或者一层坏了让另一层跟着不
 * 生效（项目那一份手写错了，数据根那几格也跟着读不到）；或者坏着的时候照写 —— 要往一份结构不成立的
 * 文件里插字节，就是替它猜结构。
 */
class Layer {
  /** 这一份文件里真正生效的那几格（键 → 值）；坏着或文件不在时是空的 */
  readonly overrides = new Map<string, unknown>();
  /** 盘上那一份，最近一次读或写之后的样子 */
  private text = "";
  /** 那一份的树（保住注释与排版）；文件不在、或者语法坏着时是 `undefined` */
  private tree: JsoncNode | undefined;
  /** 语法坏着（或者读不出来）时那一句：写口据此拒，句子与启动那一句同一条 */
  private trouble: string | undefined;
  /** 上一趟点名过的未知键：同一个键不重复说（重读挂在每一笔写入的尾巴上） */
  private unknownWarned: ReadonlySet<string> = new Set();
  /** 上一趟点名过的不合法值（键 → 写进去的样子）：同一个坏值不重复说，换了值再说 */
  private badWarned: ReadonlyMap<string, string> = new Map();
  /** 上一趟说过的坏文件那一句：同一个文件、同一个错不重复说 */
  private troubleSaid = "";

  /**
   * @param at 这一份文件在盘上叫什么（`paths.settingsFile` 或 `projectSettingsFile(cwd)`）：几句告警里
   * 都要能读出它来，用户才知道去改哪一份。
   */
  constructor(
    private readonly file: SettingsFile,
    readonly at: string,
    private readonly entries: ReadonlyMap<string, SettingEntry>,
    private readonly log: Log,
  ) {}

  /** 语法坏着（或者读不出来）时那一句；不坏就是 `undefined` */
  get broken(): string | undefined {
    return this.trouble;
  }

  /**
   * 读盘（`TRD.md` §18.3 / §18.5）：文件不在（空串）→ 这一层没有覆盖值；语法不成立 → 这一层一格都
   * 不生效、记一句、文件一个字节不改；读得通 → 逐格取覆盖值，某一格不合法就那一格不生效并点名
   * （别的格照旧）。
   *
   * 数据根那一层由 `App.start()` 读一次（写口写完再读一次）；项目那一层每次要它都读一遍
   * （{@link Settings.forCwd}）—— 它按项目，而项目是活的。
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
      // 一份全新的数据根（或者一个自己没有这一份文件的项目）不是坏文件，只是没有覆盖值
      this.tree = undefined;
      this.trouble = undefined;
      this.troubleSaid = "";
      this.overrides.clear();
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
    this.trouble = undefined;
    this.troubleSaid = "";
    this.apply(parsed.root);
  }

  /**
   * 只把这一格写进**这一层**的文件（`value` 给 `undefined` 就是删那一格）。
   *
   * 语法坏着的时候拒：要往一份结构不成立的文件里插字节，就是替它猜结构；句子与启动那一句同一条
   * （同一个文件、同一个错），先修文件。
   */
  async store(key: string, value: unknown): Promise<void> {
    if (this.trouble !== undefined) {
      throw new HostError(
        "invalid-params",
        "config-unreadable",
        `这一次一个字都没写：${this.trouble}`,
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

  /** 语法读不通（或者读不出来）：这一层一格都不生效、记一句、文件一个字节不改 */
  private markBroken(why: string): void {
    this.tree = undefined;
    this.trouble = why;
    this.overrides.clear();
    // 同一个文件、同一个错只说一次：项目那一份每到要读它的时候都重读一遍，坏着的时候一句一行会把
    // 日志刷满（「一句刷满屏就等于没有」，§18.3 的同一句话）
    if (this.troubleSaid !== why) {
      this.troubleSaid = why;
      this.log.error(why);
    }
  }

  /**
   * 把这一层那份逐格读进来：认得的取覆盖值，不认得的那一格不生效并点名，谁也不认的键留着不动、点名
   * 一次。
   *
   * 逐格处置而不是整份作废：一格写坏了不该让别的格跟着读不到（`TRD.md` §18.5 第二条）。
   */
  private apply(root: JsoncNode): void {
    this.overrides.clear();
    const unknown: string[] = [];

    for (const member of root.members) {
      const entry = this.entries.get(member.key);
      if (entry === undefined) {
        unknown.push(member.key);
        continue;
      }
      const value = member.value.value;
      if (accepts(entry, value)) {
        this.overrides.set(member.key, value);
        continue;
      }
      this.reportBad(entry, member.value);
    }

    this.reportUnknown(unknown);
  }

  /** 某一格的值不合法：那一格不生效、点名是哪一格（同一个坏值只说一次） */
  private reportBad(entry: SettingEntry, value: JsoncNode): void {
    const raw = this.text.slice(value.start, value.end);
    if (this.badWarned.get(entry.key) === raw) return;
    this.badWarned = new Map(this.badWarned).set(entry.key, raw);
    this.log.warn(
      `Cannot use ${entry.key} of "${this.at}": this setting${requirementInLog(entry)}, so its default is in force (wrote ${raw})`,
    );
  }

  /** 谁也不认的键：不删、不改写，但点名一句（同一个文件里的同一个键只说一次） */
  private reportUnknown(keys: readonly string[]): void {
    for (const key of keys) {
      if (this.unknownWarned.has(key)) continue;
      this.log.warn(`Cannot read ${key} of "${this.at}": unknown field, ignored`);
    }
    this.unknownWarned = new Set(keys);
  }
}

/**
 * 「这一次的处境」：一个项目（`workspaceId`，从库里查到它的目录）或者一个目录（`cwd`，一次性执行体与
 * 子代理那几条路手里只有它）。两个都没给就是「没有项目语境」。
 *
 * 同一个形状两处用：设置读哪一层（{@link Settings.scoped}）与文案按哪一层的 `language` 渲染
 *（`app/i18n/Translations.ts` 的 `at`）—— 「读的那一侧按这一次的处境」只写一遍（`TRD.md` §18.3）。
 */
export interface SettingsWhere {
  readonly workspaceId?: string;
  readonly cwd?: string;
}

export class Settings extends SettingsReads {
  private readonly entries = new Map<string, SettingEntry>();
  /** 数据根那一层（`<数据根>/v2/settings.json`）：**没有项目语境**时读的就是它 */
  private readonly user: Layer;
  /** 项目那几层，按目录（`<项目>/.ai-zen/settings.json` 那一份）：读到过的留在这儿 */
  private readonly projects = new Map<string, Layer>();

  /**
   * @param file 数据根那一份的读写口（`AppDeps.settings` 没交时是 `paths.settingsFile`）
   * @param at 数据根那一份在盘上叫什么（告警里点名的那条路径）
   * @param cwdOf 项目 id → 那个目录（`Workspaces.row(id).cwd`）；不给就是「这台宿主不认项目」—— 只有
   * 数据根那一层（用例台面这样造）。认不出的 id 交回 `undefined`，{@link forWorkspace} 据此报
   * `not-found`：设置这一域不认识项目，只认这一格。
   */
  constructor(
    file: SettingsFile,
    at: string,
    private readonly log: Log,
    private readonly record?: RecordUndo,
    private readonly cwdOf: (workspaceId: string) => string | undefined = () => undefined,
  ) {
    super();
    this.user = new Layer(file, at, this.entries, log);
  }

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
    // 登记发生在一颗插件装上的那一趟里，而读盘在那一趟之后（`App.start()`）：所以这一笔撤销时
    // 这一格还没被文件覆盖过，删掉登记就是「没登记过」—— 两层文件里就算写着这个键，读也读不到
    // （问没登记的键当场抛）。
    this.record?.(() => {
      this.entries.delete(entry.key);
    });
  }

  /**
   * 读一格（**数据根那一层**）：覆盖后的值，缺省是登记里那个默认 —— 缺省只在登记这一处补。
   *
   * 没登记的键是装配错，当场抛：那一格要么有人登记，要么它不存在（`TRD.md` §18.1）。
   * 有项目语境的读口问 {@link scoped}（按那个项目合成），不是这一条。
   */
  read<T>(key: string): T {
    return this.valueOf(key, undefined) as T;
  }

  /** 整份表（**数据根那一层**）：登记的五样加每一格现在的值与它来自哪一层 */
  rows(): readonly SettingRowWithLayer[] {
    return this.rowsOf(undefined);
  }

  /**
   * 读数据根那一份盘：`App.start()` 那一趟一次，以及数据根那一层的写口写完之后的这一次重读。
   *
   * 项目那几份不在这里读：它们按项目，要读的那一刻才读（{@link forCwd}）。
   */
  async load(): Promise<void> {
    await this.user.load();
  }

  /**
   * 写一格到**数据根那一份**（`TRD.md` §18.4）：按登记校验 → 只把这一格写进文件 → 重读。
   *
   * 收到的值不合登记就拒，不写盘：校验在宿主这一侧（与旧的那一条用户决策同一条）。
   */
  async write(key: string, value: unknown): Promise<void> {
    this.check(key, value);
    await this.user.store(key, value);
  }

  /** 恢复默认：把那一格从**数据根那一份**里**删掉**（不是写一个默认值进去） */
  async reset(key: string): Promise<void> {
    this.check(key, undefined);
    await this.user.store(key, undefined);
  }

  /**
   * 某个项目那一层的读与写：先读一遍那个项目那一份（`<cwd>/.ai-zen/settings.json`），再交回按它合成
   * 的读口。
   *
   * 为什么每次都重读：数据根那一份只在启动与写入之后读（§18.3），它一份管整台宿主；项目那一份按
   * 项目 —— 会话唤醒、`settings.get` / `settings.set` 各问一次，问到的是那一刻盘上的样子。文件不在
   * 就是没有这一层（不建、不报错）。
   *
   * `workspaceId` 在库里没有那一行就是 `not-found`：认不出的项目没有「它的设置」。
   */
  async forWorkspace(workspaceId: string): Promise<SettingsScope> {
    const cwd = this.cwdOf(workspaceId);
    if (cwd === undefined) {
      throw new HostError(
        "not-found",
        "workspace-missing",
        `读不出项目「${workspaceId}」的设置：库上没有这一行`,
        { entity: "workspace", workspaceId },
      );
    }
    return await this.forCwd(cwd);
  }

  /**
   * 同一个项目那一层，按目录给：一次性执行体（`runtime.agent.runOnce`）与子代理那几条路手里只有
   * `cwd`，没有项目行 —— 它们读的就是那个目录自己的那一份。
   */
  async forCwd(cwd: string): Promise<SettingsScope> {
    const layer = this.layerAt(cwd);
    await layer.load();
    return new SettingsScope(this, layer);
  }

  /**
   * **已经读过**的那一层（同步），按这一处的处境取：给 `workspaceId` 就按那个项目，给 `cwd` 就按那个
   * 目录；两个都没给、或者那一层还没读过，就是数据根那一层（{@link Settings} 自己）。
   *
   * 为什么有这一格：工具调用、子代理派活、自动起名这些地方在**调用那一刻**要读设置，而那一刻不该
   * 再读一次盘（那一层在会话唤醒时读过、写入之后也重读过 —— 盘上被手改的那一份要到下一次唤醒或下
   * 一次写口才进来，与数据根那一份「不自己进来」是同一条口径）。
   */
  scoped(where: SettingsWhere): SettingsView {
    const cwd =
      where.cwd ?? (where.workspaceId === undefined ? undefined : this.cwdOf(where.workspaceId));
    const layer = cwd === undefined ? undefined : this.projects.get(resolve(cwd));
    return layer === undefined ? this : new SettingsScope(this, layer);
  }

  /**
   * 忘掉一个目录那一层：项目被删掉那一刻调（`Workspaces.remove`）。
   *
   * 盘上那一份文件一个字节都不动（那是用户的目录）—— 忘的只是这一台宿主手上的缓存：项目没了，它那
   * 一份就该跟着从内存里摘掉；同一个目录之后再被认成项目时重新读一遍。
   */
  forgetProject(cwd: string): void {
    this.projects.delete(resolve(cwd));
  }

  /**
   * 某一格的值：项目那一层（给了就先用它）→ 数据根那一层 → 登记里的默认。
   *
   * `SettingsScope` 用的内部口（它拿自己那一层当第二格参数）；外部的读口是 `read` / `rows`。
   */
  valueOf(key: string, project: Layer | undefined): unknown {
    const entry = this.entries.get(key);
    if (entry === undefined) {
      throw new Error(`设置格「${key}」没有主人：没有人登记的格读不到`);
    }
    const fromProject = project?.overrides.get(key);
    if (fromProject !== undefined) return fromProject;
    const fromUser = this.user.overrides.get(key);
    if (fromUser !== undefined) return fromUser;
    return entry.default;
  }

  /**
   * 整份表（按给定的那一层合成；不给就是数据根那一层）。
   *
   * 与 {@link valueOf} 同一条：`SettingsScope` 用的内部口，外部的读口是 `rows`。
   */
  rowsOf(project: Layer | undefined): readonly SettingRowWithLayer[] {
    return [...this.entries.values()].map((entry) => ({
      key: entry.key,
      type: entry.type,
      ...(entry.values === undefined ? {} : { values: [...entry.values] }),
      ...(entry.range === undefined ? {} : { range: entry.range }),
      ...(entry.choices === undefined ? {} : { choices: entry.choices }),
      default: entry.default,
      label: entry.label,
      value: this.valueOf(entry.key, project),
      layer: this.layerOf(entry.key, project),
    }));
  }

  /**
   * 写口那一道校验：这一格登记过、值收得下（`value` 给 `undefined` 是 `reset` 那一趟 —— 只查这一格
   * 有没有主人）。子句与数据根那一层共用一份：两层拒的是同一件事、说的是同一句话。
   *
   * `SettingsScope` 用的内部口：写项目那一层的两条道（`write` / `reset`）先过它再落盘。
   */
  check(key: string, value: unknown): void {
    const entry = this.entryOf(key);
    if (value === undefined) return;
    if (accepts(entry, value)) return;
    throw new HostError(
      "invalid-params",
      "input-invalid",
      `设置「${key}」收不下 ${shown(value)}：这一格${requirementOf(entry)}`,
      { entity: "setting", settingKey: key },
    );
  }

  /** 某一格的值来自哪一层（`settings.get` 那一格 `layer`） */
  private layerOf(key: string, project: Layer | undefined): SettingLayer {
    if (project?.overrides.has(key) === true) return "workspace";
    if (this.user.overrides.has(key)) return "user";
    return "default";
  }

  /** 这个目录那一层：没有就记一份空的（**不建文件** —— 文件不在就是没有这一层） */
  private layerAt(cwd: string): Layer {
    const at = resolve(cwd);
    const known = this.projects.get(at);
    if (known !== undefined) return known;
    const path = projectSettingsFile(at);
    const layer = new Layer(settingsFileAt(path), path, this.entries, this.log);
    this.projects.set(at, layer);
    return layer;
  }

  /** 这一格的登记；没登记过就是调用方写错了键（装配错，不是入参错） */
  private entryOf(key: string): SettingEntry {
    const entry = this.entries.get(key);
    if (entry === undefined) {
      throw new Error(`设置格「${key}」没有主人：要写的那一格要么有人登记，要么它不存在`);
    }
    return entry;
  }
}

/**
 * 某个项目那一层的读与写（`TRD.md` §18.4）：读是**合成结果** —— 项目有那一格就它、否则数据根那一份、
 * 否则登记里的默认，每一行还带着这一格来自哪一层；写**只碰项目那一份**（数据根那一份在那一次写里
 * 一个字节都不动）。
 *
 * 这一份是「这一次的处境」：`settings.get` / `settings.set` 给了 `workspaceId` 时、会话唤醒之后那一段
 * 会话读设置时，拿的都是它。
 */
export class SettingsScope extends SettingsReads {
  constructor(
    private readonly settings: Settings,
    private readonly layer: Layer,
  ) {
    super();
  }

  /** 这一层在盘上叫什么（`<项目>/.ai-zen/settings.json`）：告警与拒写那一句里点的就是它 */
  get at(): string {
    return this.layer.at;
  }

  /** 这一层坏着时那一句（写口据此拒）；不坏就是 `undefined` */
  get broken(): string | undefined {
    return this.layer.broken;
  }

  read<T>(key: string): T {
    return this.settings.valueOf(key, this.layer) as T;
  }

  /** 整份表（按这一层合成，每一行带 `layer`） */
  rows(): readonly SettingRowWithLayer[] {
    return this.settings.rowsOf(this.layer);
  }

  /** 写一格到**项目那一份**：按登记校验 → 只把这一格写进那一份 → 重读那一份 */
  async write(key: string, value: unknown): Promise<void> {
    this.settings.check(key, value);
    await this.layer.store(key, value);
  }

  /** 恢复默认：从**项目那一份**里删掉那一格（数据根那一份里那一格照旧） */
  async reset(key: string): Promise<void> {
    this.settings.check(key, undefined);
    await this.layer.store(key, undefined);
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
