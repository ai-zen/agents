/**
 * 行扩展格的登记表：模块在装配期认领它那几格（`TRD.md` §4.2）。
 *
 * 这是插件第五个口，与另外四个同形：`provide` 挂模块、`routes.register` 挂过程、`pipeline(stage).use`
 * 挂中间件、`on` 订阅事实，`rows.claim` 认领一行的格子。**认领是一个动作，不是一份声明** —— 与
 * 「把扩展点写成一份描述符挂在模块对象上」是两件不同的事：描述符让插件退化成配置条目，而这一格是
 * 插件在 `install(app)` 里依次调用的一步，与其余四个口一样能被漏、被改、被看懂。
 *
 * 行的形状分两半：核心那几格（身份与会话自身的事实，`session/records.ts` 的 `sessionRowSchema`）与
 * 模块认领的几格（落在行上那一袋 `ext` 里，键由认领方给）。不认领，行上就没有那几格 —— 这就是 §4.2
 * 那句「不装哪个模块，它那几格就不存在」在代码里的样子。
 *
 * 两种行共用这一张表，差别只在底子：会话行在库里（那几格本来就是 `ext` 那一袋 JSON），定义行的底子
 * 是一份人可编辑的文件（`agents/<id>.json`）—— 于是定义那一种多三格（`fileKey` / `fromFile` /
 * `checkFile`）：§4.3 那一句「模块注册『认领哪些键 + 怎么归一』」里的「哪些键」就是文件里那个键，
 * 「怎么归一」就是 `fromFile`；写盘之前那一判（`checkFile`）跟着同一格走。
 *
 * 另一份人可编辑的偏好（`settings.json`）**不走这张表**：它没有行、每一格还带类型与默认值，那是
 * 设置那一域的登记（`app.settings.register`，§18）—— 同一件事的两种底子，各自的那张表。
 *
 * 这里会出什么错：两个模块认领同一行上的同一个键。那样抬上来的那一格取决于谁的 `fold` 后跑（后跑的
 * 赢），先跑的那个模块的格静默失效 —— 所以重键在装配期抛，句子点名两个认领方。
 */
import type { Log } from "./ports.js";
import type { RecordUndo } from "./scope.js";

/** 行有哪几种：会话行与定义行。认领按这个维度分开，两种之间的键互不相干 */
export type RowEntity = "session" | "definition";

/** 建行那一刻认领方拿得到的事实：今天只有血缘（`null` = 人建的这段会话） */
export interface RowCreationFacts {
  readonly lineage: string | null;
}

/**
 * 一格认领：`ext` 里的哪一个键、以及「行 → 这一格的键值」怎么折。
 *
 * 会话行与定义行各自用到这张表里的几格：会话行用 `key` / `fold` / `defaults`，定义行五格全用。
 *
 * `fold` 必须**不抛**且给出完整的一份：那几格读不出来时交出厂值（口径与读一份写坏的配置相同）。
 * 它跑在每一次行过线的时候（`session.list` 一行一次），所以只许读、不许写、不许 await。
 */
export interface RowCells {
  /** `ext` 那一袋里的键（交接那一模块认领的是 `ext.handoff`） */
  readonly key: string;
  /**
   * 行 → 抬到线上的那几格。入参只要求「有一袋 `ext`」（库里的行、过线的行都收），认领方可以拿自己
   * 那一份 `ExtBag` 类型去接。
   */
  readonly fold: (row: { readonly ext: Record<string, unknown> }) => Record<string, unknown>;
  /**
   * 建行那一刻这一袋该有什么（不给就是「一袋空」）。
   *
   * 为什么缺省也归认领方：某一格的出厂值取决于建行时的那几个事实（例如「是不是另一段会话开出来的」
   * 决定某个开关默认开不开），而那些事实只有把它建出来的那一处手里有。让核心自己算，就等于核心得
   * 知道这一袋里每一格是什么意思 —— 那正是 `§9` 末句不许的那件事。
   */
  readonly defaults?: (created: RowCreationFacts) => Record<string, unknown>;
  /**
   * 人可编辑的那一份（`agents/<id>.json`）：这一格在文件里叫什么（点分路径：`a.b` 就是文件里的
   * `{ "a": { "b": … } }`）。
   *
   * 为什么是认领方给的一格字符串而不是核心认几个键名：文件里那几格是**模块的**字段（§4.2），核心
   * 一旦写下其中一个名字，不装那个模块的宿主也还认得它 —— 那正是这一笔要拆掉的东西。
   */
  readonly fileKey?: string;
  /**
   * 定义行：文件里那一个键折成 `ext[key]` 那一份。
   *
   * 入参是 `fileKey` 指到的那一格（没有就是 `undefined`）。缺了、写坏了交回什么由认领方定 —— 这一格
   * 缺省是多少只有它知道，而「缺就是缺、不许拿一个核心不知道来路的数糊上」这一条也由它守。
   */
  readonly fromFile?: (value: unknown, where: string, log: Log) => Record<string, unknown>;
  /**
   * 人可编辑的那一份（`agents/<id>.json`）：写一份文件之前属于这一格的判据（拒就抛 `HostError`，
   * 不拒就一个字不说）。
   *
   * 为什么判据归认领方：装了哪一颗才要求哪一格有数，没装就没有这一格、也不许拒（§4.2 末句）。核心
   * 自己写下「这一格必填」就等于替没装的模块要求了它。
   */
  readonly checkFile?: (document: Record<string, unknown>) => void;
}

/**
 * 认领表。挂模块的先后就是认领的先后，抬格按这个顺序叠（同一行上不同键之间没有次序依赖，
 * 次序只让 `fold` 的副作用可预期 —— 而 `fold` 本来就不许有副作用）。
 */
export class Rows {
  private readonly byEntity = new Map<RowEntity, Map<string, RowCells>>();

  /** `record` 是安装作用域那一格（`app/scope.ts`）：这一格认领要能只撤它自己 */
  constructor(private readonly record?: RecordUndo) {}

  /**
   * 认领一行上的几格。`entity` 说的是**哪一种行**：会话行与定义行各有各的认领方，同一个键在两边
   * 不冲突（`ext.handoff` 在会话行上是这一段的三格，在定义行上是这条定义的交接线）。
   */
  claim(entity: RowEntity, cells: RowCells): void {
    let table = this.byEntity.get(entity);
    if (table === undefined) {
      table = new Map();
      this.byEntity.set(entity, table);
    }
    const taken = table.get(cells.key);
    if (taken !== undefined) {
      throw new Error(
        `行扩展格「${cells.key}」（${entity}）被两个模块同时认领：一格只有一个认领方，` +
          `要么换个键，要么两处合成一个模块`,
      );
    }
    table.set(cells.key, cells);
    // 只删认领的那一格：同一种行上另几格是别颗插件的
    const inTable = table;
    this.record?.(() => inTable.delete(cells.key));
  }

  /** 这一种行上认领着的全部格子，按认领的先后（行过线时按这个顺序叠） */
  claims(entity: RowEntity): readonly RowCells[] {
    return [...(this.byEntity.get(entity)?.values() ?? [])];
  }
}

/** 折一行的扩展格：按认领顺序叠上去（重键在装配期已经拦掉了，这里不再判） */
export function foldRowCells(
  claims: readonly RowCells[],
  row: { readonly ext: Record<string, unknown> },
): Record<string, unknown> {
  let wire: Record<string, unknown> = { ...row };
  for (const one of claims) wire = { ...wire, ...one.fold(row) };
  return wire;
}
