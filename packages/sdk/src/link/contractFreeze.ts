/**
 * 契约指纹：把过程表的形状折成能逐字比对的文字，给 `TRD.md` §10 那一句「只许往表上加名字，不许改已有
 * 名字的入参与出参形状」一条机器判据。
 *
 * 为什么要有这一份：核心表与四张模块表都是 `as const` 的对象。类型只保证「表上的名字与它那两份 schema
 * 对得上」，它不说「与昨天那一份同形」—— 把某条过程入参里的 `z.string()` 改成 `z.string().min(1)`、
 * 把出参里的一格删掉、把一格从可选改成必填，编译器一个字都不说，而读的一方照旧按旧形状写，症状要等到
 * 某一次调用传不进来才显出来。这里把每一格折成一行文字，与 `test/contract-freeze.json` 里那一份比：
 * 少名字、改形状、多名字都红。
 *
 * 为什么住在 `src`（生产构建会带上它）：判据与它的生成口必须是同一份实现。用例读 `src`（改完形状当场
 * 红，不必先构建），`scripts/contract-freeze.mjs` 读 `dist`（一条命令生成快照）。在脚本里再抄一份
 * 指纹算法的话，两份迟早不一致，而不一致的那一天两块尺子对同一张表说两种话。
 *
 * 指纹里有什么：每一格 zod 节点的类型；对象的键集合（按键排序）；每一格的可选（`key?:`）与可空；
 * 数组的元素；枚举与字面量的取值；联合的成员；元组与它的剩余项；每一格 checks 的种类与它们的标量参数
 * （`min_length[minimum=1]` 那一路）。文档文字（`describe`）不进指纹：那是说明，不是形状。
 *
 * 指纹里没有什么，这是它的边界：
 * - `borrowedSchema<T>()` 那一格只记成 `borrowed`。`T` 在运行期已经被抹掉，`z.custom<T>` 交回的那份
 *   predicate 对每一份 `T` 都是同一个函数，于是「同一个位置上换了一份借来的形状」抓不到 —— 那件事归
 *   拥有那份字段的那一层（`TRD.md` §10：字段判据留在拥有它的那一层），这一层本来就不解 `T`。
 * - 函数值的判据抓不到：`.refine(...)` / `.transform(...)` 只记「这里有这么一格」，判据本身不进指纹。
 * - `z.lazy` 后面那一份不展开，记成 `lazy`（展开要跑兑现函数，而它可能是自指的）。
 * - 认不出的 zod 节点写成 `unhandled:<type>`，不静默省掉：省掉的那一格从此不在指纹里，而它的形状怎么改
 *   都没人看见。
 * - 只按文字比对，不做语义等价推导：`z.string().min(1)` 与 `z.enum(["a"])` 当然不同，两个写法的
 *   `z.union([z.string(), z.number()])` 与成员换个次序的那一份也不同（红一次，是让人看一眼，不是漏报）。
 */
import type { ProcedureTable } from "./Procedures.js";
import { coreProcedures } from "./coreProcedures.js";
import { guardProcedures } from "../plugins/guard/procedures.js";
import { handoffProcedures } from "../plugins/handoff/procedures.js";
import { mcpProcedures } from "../plugins/mcp/procedures.js";
import { upgradesProcedures } from "../plugins/upgrades/procedures.js";

/**
 * zod 的内部节点。这份形状**不是** zod 的公开 API（公开的是它的推断类型），所以这里按 duck typing 认：
 * 认不出的那一格落在 `unhandled:<type>` 上，红给读的人看，而不是让指纹悄悄少一格。
 */
interface ZodNode {
  readonly _zod?: { readonly def?: ZodDef };
}

interface ZodDef {
  readonly type?: string;
  readonly shape?: Record<string, ZodNode>;
  readonly catchall?: ZodNode;
  readonly element?: ZodNode;
  readonly options?: readonly ZodNode[];
  readonly left?: ZodNode;
  readonly right?: ZodNode;
  readonly entries?: Record<string, unknown>;
  readonly values?: readonly unknown[];
  readonly innerType?: ZodNode;
  readonly keyType?: ZodNode;
  readonly valueType?: ZodNode;
  readonly items?: readonly ZodNode[];
  readonly rest?: ZodNode | null;
  readonly in?: ZodNode;
  readonly out?: ZodNode;
  readonly checks?: readonly unknown[];
}

/** 一条过程在快照里的那一格：动词与入参、出参各自的指纹 */
export interface ProcedureFingerprint {
  readonly kind: string;
  readonly input: string;
  readonly output: string;
}

/** 一张表的指纹：过程名到它那一格，按键排序 */
export type TableFingerprint = Readonly<Record<string, ProcedureFingerprint>>;

/** 快照里的全部表：表名（`core` / 四张模块表）到它那一份 */
export type ContractTables = Readonly<Record<string, TableFingerprint>>;

/**
 * 契约上的一处变化。三种：`added`（表上多了这个名字）、`removed`（少了一个）、`shape`（名字还在，
 * 动词或入参出参变了）。
 */
export type ContractChange =
  | {
      readonly table: string;
      readonly name: string;
      readonly what: "added";
      readonly after: ProcedureFingerprint;
    }
  | {
      readonly table: string;
      readonly name: string;
      readonly what: "removed";
      readonly before: ProcedureFingerprint;
    }
  | {
      readonly table: string;
      readonly name: string;
      readonly what: "shape";
      readonly before: ProcedureFingerprint;
      readonly after: ProcedureFingerprint;
    };

/**
 * 被冻结的那五张表：核心表与 SDK 根上转出的四张模块表（`TRD.md` §10：核心表 + 交接与防护那四条在模块
 * 表里；`mcp` 与 `upgrades` 同理）。
 *
 * 这一份是「冻结的是什么」的唯一声明：用例、生成快照的脚本都从它取。这里多一张表、少一张表，都不会有
 * 别处跟着长 —— 少一张表意味着那一张的形状从此没人盯。
 */
export function frozenTables(): Readonly<Record<string, ProcedureTable>> {
  return {
    core: coreProcedures,
    handoff: handoffProcedures,
    guard: guardProcedures,
    mcp: mcpProcedures,
    upgrades: upgradesProcedures,
  };
}

/** 一张表的指纹：逐条过程折一次，键排序（快照因此是逐字稳定的，`git diff` 里只看得到真变了的那几行） */
export function fingerprintTable(table: ProcedureTable): TableFingerprint {
  const out: Record<string, ProcedureFingerprint> = {};
  for (const name of Object.keys(table).sort()) {
    const one = table[name];
    out[name] = {
      kind: one.kind,
      input: fingerprintNode(one.input, new Set()),
      output: fingerprintNode(one.output, new Set()),
    };
  }
  return out;
}

/** 几张表各自的指纹。`stack` 每格一份：两张表之间不共享节点，共享了也要各记各的 */
export function fingerprintsOf(tables: Readonly<Record<string, ProcedureTable>>): ContractTables {
  const out: Record<string, TableFingerprint> = {};
  for (const name of Object.keys(tables).sort()) out[name] = fingerprintTable(tables[name]);
  return out;
}

/**
 * 一格 zod 节点的指纹。
 *
 * `stack` 是这一支递归上的祖先：自指的 schema（`z.lazy` 那种来回引用）必须在第二个自己上停住，否则
 * 这份计算不返回。
 */
function fingerprintNode(node: unknown, stack: Set<unknown>): string {
  const def = (node as ZodNode | undefined)?._zod?.def;
  if (def === undefined || typeof def.type !== "string") return "opaque";
  if (stack.has(node)) return "recursive";
  stack.add(node);
  try {
    return `${bodyOf(def, stack)}${checksOf(def.checks)}`;
  } finally {
    stack.delete(node);
  }
}

/**
 * 节点自己那一部分（不含 checks）。认得的类型逐格展开，认不得的写明 `unhandled:<type>`：一种新的 zod
 * 节点在指纹里是个问号，不是一格空白 —— 空白会让「它换了形状」这件事无声无息地过去。
 */
function bodyOf(def: ZodDef, stack: Set<unknown>): string {
  const inner = (node: ZodNode | undefined): string => fingerprintNode(node, stack);
  switch (def.type) {
    case "array":
      return `array<${inner(def.element)}>`;
    case "object": {
      const shape = def.shape ?? {};
      const fields = Object.keys(shape)
        .sort()
        .map((key) => {
          const field = shape[key];
          // 可选那一格写在键上（`b?:number`）而不是折成 `optional<number>`：读 diff 的人要一眼看见
          // 「这一格从必填变成了可选」，而不是去比两层尖括号
          const optional = field?._zod?.def?.type === "optional";
          const rendered = optional ? inner(field._zod?.def?.innerType) : inner(field);
          return `${key}${optional ? "?" : ""}:${rendered}`;
        });
      const catchall = def.catchall;
      const extra =
        catchall === undefined || catchall._zod?.def?.type === "never"
          ? ""
          : `+catchall<${inner(catchall)}>`;
      return `object{${fields.join(",")}}${extra}`;
    }
    case "optional":
      return `optional<${inner(def.innerType)}>`;
    case "nonoptional":
      return `nonoptional<${inner(def.innerType)}>`;
    case "nullable":
      return `nullable<${inner(def.innerType)}>`;
    case "default":
    case "prefault":
      // 默认值本身不进指纹：入参那一侧有它就意味着这一格可以不传（可选这件事由 `default<...>` 说出来），
      // 而换成哪个默认值不改形状
      return `default<${inner(def.innerType)}>`;
    case "catch":
      return `catch<${inner(def.innerType)}>`;
    case "readonly":
      return `readonly<${inner(def.innerType)}>`;
    case "union":
      return `union(${(def.options ?? []).map((one) => inner(one)).join("|")})`;
    case "intersection":
      return `intersection(${inner(def.left)}&${inner(def.right)})`;
    case "tuple": {
      const items = (def.items ?? []).map((one) => inner(one)).join(",");
      return `tuple(${items})${def.rest ? `+${inner(def.rest)}` : ""}`;
    }
    case "record":
      return `record(${inner(def.keyType)},${inner(def.valueType)})`;
    case "set":
      return `set<${inner(def.valueType)}>`;
    case "map":
      return `map(${inner(def.keyType)},${inner(def.valueType)})`;
    case "pipe":
      return `pipe(${inner(def.in)}→${inner(def.out)})`;
    case "literal":
      return `literal(${(def.values ?? [])
        .map((value) => literalText(value))
        .sort()
        .join("|")})`;
    case "enum":
      return `enum(${Object.values(def.entries ?? {})
        .map((value) => literalText(value))
        .sort()
        .join("|")})`;
    case "lazy":
      return "lazy";
    case "custom":
      // `borrowedSchema<T>()` 落在这里。`T` 已经被抹掉，这一格只能说到「借来的」为止
      return "borrowed";
    case "void":
    case "string":
    case "number":
    case "boolean":
    case "bigint":
    case "date":
    case "symbol":
    case "undefined":
    case "null":
    case "any":
    case "unknown":
    case "never":
    case "nan":
      return def.type;
    default:
      return `unhandled:${def.type}`;
  }
}

/**
 * 一格节点的 checks（`min_length` 那一路）折成 `[kind[key=value,…]]`。
 *
 * 为什么 checks 要进指纹：入参上多加一个 `.min(1)` 就是「不许传空串」—— 那是形状的一部分，客户端照
 * 旧的写法传一个空串从此被判 `invalid-params`。函数值的参数（`when`、`tx` 那一类判断）不进指纹：它们
 * 在任何同种 check 上都是同一份形状，写进去只会让 diff 更响而不更准。
 */
function checksOf(checks: readonly unknown[] | undefined): string {
  if (checks === undefined || checks.length === 0) return "";
  return `[${checks.map((check) => checkText(check)).join(",")}]`;
}

/** 一格 check 的文字。参数按键排序，标量之外的东西（函数、对象）不写 */
function checkText(check: unknown): string {
  const def = (check as { readonly _zod?: { readonly def?: Record<string, unknown> } })?._zod?.def;
  if (def === undefined) return "check";
  const kind = typeof def.check === "string" ? def.check : "check";
  const params: string[] = [];
  for (const key of Object.keys(def).sort()) {
    if (key === "check" || key === "type") continue;
    const text = scalarText(def[key]);
    if (text !== undefined) params.push(`${key}=${text}`);
  }
  return params.length === 0 ? kind : `${kind}[${params.join(",")}]`;
}

/**
 * 标量的文字（`1`、`false`、`safeint`、`/^a+$/`）。函数与别的对象交回 `undefined`：它们进不了指纹，
 * 于是由上面那一支决定怎么写。
 */
function scalarText(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (value instanceof RegExp) return `/${value.source}/${value.flags}`;
  if (Array.isArray(value)) {
    const parts = value.map((one) => scalarText(one));
    return parts.every((one) => one !== undefined) ? `[${parts.join(",")}]` : undefined;
  }
  return undefined;
}

/** 字面量那一格（枚举取值、`z.literal` 的取值）的文字：`null` 与 `true` 也要写得能分辨 */
function literalText(value: unknown): string {
  return scalarText(value) ?? JSON.stringify(value) ?? String(value);
}

/**
 * 两份指纹之间的差：`before` 是快照里那一份，`after` 是此刻的表。
 *
 * 三样判据都在这里，一个字都不靠人记：少名字（`removed`）、改形状（`shape`）、多名字（`added`）。
 * 两类表名不对齐的也算：快照里有、此刻没有的那张表，它的每个名字各报一条 `removed`（反过来各一条
 * `added`）—— 少了一整张表比少一条名字更该红。
 */
export function contractDiff(
  before: ContractTables,
  after: ContractTables,
): readonly ContractChange[] {
  const changes: ContractChange[] = [];
  for (const table of unionKeys(before, after)) {
    const was = before[table] ?? {};
    const now = after[table] ?? {};
    for (const name of unionKeys(was, now)) {
      const old = was[name];
      const next = now[name];
      if (old === undefined) {
        changes.push({ table, name, what: "added", after: next! });
      } else if (next === undefined) {
        changes.push({ table, name, what: "removed", before: old });
      } else if (old.kind !== next.kind || old.input !== next.input || old.output !== next.output) {
        changes.push({ table, name, what: "shape", before: old, after: next });
      }
    }
  }
  return changes;
}

/**
 * 这一份差是不是「只加了名字」—— 生成快照的脚本只在这一种差上落笔。
 *
 * 为什么要有这一格：`--write` 若照单全收，那么「改一格形状」和「加一个名字」在快照上长得一模一样，
 * 冻结就退化成一台盖章机 —— 人只要跑一次，什么都算数。改形状要落进快照，得先把快照里那一条删掉
 * （那一次删除在 `git diff` 里看得见），再跑一次 `--write`。
 */
export function additionsOnly(changes: readonly ContractChange[]): boolean {
  return changes.every((change) => change.what === "added");
}

/** 两份指纹里出现过的全部键，排序：diff 的次序不取决于谁先写 */
function unionKeys(
  before: Readonly<Record<string, unknown>>,
  after: Readonly<Record<string, unknown>>,
): string[] {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
}
