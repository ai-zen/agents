/**
 * `settings.json` 那一份的读与写：JSONC（允许注释与尾逗号）解析成一棵保留**字节位置**的树，写回只动改的
 * 那一段（`TRD.md` §18.3）。
 *
 * 为什么不用 `JSON.parse` 之后再 `JSON.stringify`：那样一轮写回就把用户手写的注释、空行、缩进、键的次序
 * 全换掉了 —— 一份人可编辑的文件被我们改一次就重排一次，人写的内容静默消失。所以读与写共用这一棵树：
 * 每个节点记着自己在那份文本里的起止位置，改一格就是换掉那一格的值那一段字节，别的字节一个都不动。
 *
 * 这里会出什么错：包裹的注释位置算错（删一格时把上一格的行尾注释也带走、或者留下一个孤零零的逗号）；
 * 语法不成立时给不出「错在哪一行哪一列」—— 那一句是人修文件时唯一的线索。
 *
 * 语法照 JSONC 收三样：`//` 与 `/* *​/` 两种注释、对象与数组的尾逗号。别的（单引号、没引号的键、`NaN`）
 * 都不认 —— 那些不是 JSONC，认了就等于我们自己造一门方言。
 */

/** 解析出的一个节点：`kind` 之外，`start` / `end` 是它在原文里的字节区间（左闭右开） */
export interface JsoncNode {
  readonly kind: "object" | "array" | "string" | "number" | "boolean" | "null";
  readonly start: number;
  readonly end: number;
  /** 标量节点的值；对象与数组交 `undefined` */
  readonly value: unknown;
  /** 对象那一层的成员（别的种类是空表） */
  readonly members: readonly JsoncMember[];
  /** 数组那一层的元素（别的种类是空表） */
  readonly elements: readonly JsoncNode[];
}

/** 对象里的一个成员：`start` 是键那个引号，`end` 是值之后的那一格 */
export interface JsoncMember {
  readonly key: string;
  readonly start: number;
  readonly end: number;
  readonly value: JsoncNode;
}

/** 语法不成立时交的那一句：哪个位置、错在哪（行与列从 1 数起，人打开编辑器对得上） */
export interface JsoncError {
  readonly message: string;
  readonly line: number;
  readonly column: number;
}

export type JsoncParse =
  | { readonly ok: true; readonly root: JsoncNode }
  | { readonly ok: false; readonly error: JsoncError };

/**
 * 读一份文本。空格 / 换行 / 注释是这里唯一被跳过的三样；解析走不到底、或者到底之后还剩东西，都是语法错。
 */
export function parseJsonc(text: string): JsoncParse {
  const reader = new Reader(text);
  try {
    reader.skip();
    const root = reader.value();
    reader.skip();
    if (!reader.atEnd()) reader.fail("Unexpected content after the document");
    return { ok: true, root };
  } catch (error) {
    if (error instanceof SyntaxProblem) return { ok: false, error: error.at };
    throw error;
  }
}

/** 对象里叫这个键的那一个成员；没有就是 `undefined`（重复的键取第一个，与 `JSON.parse` 同一条） */
export function memberOf(root: JsoncNode, key: string): JsoncMember | undefined {
  return root.members.find((member) => member.key === key);
}

/**
 * 把已有那一格的值换掉：换的是那个值在原文里的那一段字节，别的一个字节不动。
 * 值的形状由这里 `JSON.stringify` 出（一格一个值，没有注释可保 —— 那一格的值本来就是它自己）。
 */
export function withValueIn(text: string, member: JsoncMember, value: unknown): string {
  return `${text.slice(0, member.value.start)}${JSON.stringify(value)}${text.slice(member.value.end)}`;
}

/**
 * 往对象里加一格：按那份文件自己的缩进，加在最后一个成员那一行之后（它本来有尾逗号就跟它一样留着尾逗号）。
 *
 * 空对象（`{}`）没有「别的成员」可参照，用那一行的缩进再进一格 —— 这不是猜风格，是没有风格可看时的最小一步。
 */
export function withMemberAdded(
  text: string,
  root: JsoncNode,
  key: string,
  value: unknown,
): string {
  const written = `${JSON.stringify(key)}: ${JSON.stringify(value)}`;
  const last = root.members.at(-1);

  if (last === undefined) {
    const outer = lineIndentAt(text, root.start);
    const inner = `${outer}  `;
    return `${text.slice(0, root.start + 1)}\n${inner}${written}\n${outer}${text.slice(root.end - 1)}`;
  }

  const comma = commaAfter(text, last.end);
  const memberIndent = inline(text, root, last) ? `${lineIndentAt(text, root.start)}  ` : lineIndentAt(text, last.start);
  if (comma !== undefined) {
    const at = comma + 1;
    return `${text.slice(0, at)}\n${memberIndent}${written},${text.slice(at)}`;
  }
  const at = last.end;
  return `${text.slice(0, at)},\n${memberIndent}${written}${text.slice(at)}`;
}

/**
 * 从对象里删掉一格（「恢复默认」就是这一件事）。
 *
 * 那一格独占一行就整行删掉（连它的逗号与换行）：留一行空的会在文件里攒出一串空洞。它那一行还有别的东西
 * （一行写了好几个成员）时就地摘掉它自己 —— 前一个成员的逗号跟着走，或者后一个成员的逗号留着当尾逗号
 * （JSONC 认它）。
 */
export function withMemberRemoved(text: string, member: JsoncMember): string {
  const from = lineStartAt(text, member.start);
  const to = lineEndAt(text, member.end);
  const head = text.slice(from, member.start);
  const comma = commaAfter(text, member.end);
  const tail = text.slice(comma === undefined ? member.end : comma + 1, to);
  if (head.trim() === "" && tail.trim() === "") {
    // 独占一行：连换行一起删掉
    return `${text.slice(0, from)}${text.slice(Math.min(to + 1, text.length))}`;
  }

  if (comma !== undefined) {
    // 逗号后面那几个空格也跟着走：否则一行里会攒出两个空格（`{ "a": 1,  "c": 3 }`）
    let end = comma + 1;
    while (text[end] === " " || text[end] === "\t") end += 1;
    return `${text.slice(0, member.start)}${text.slice(end)}`;
  }
  const before = commaBefore(text, member.start);
  if (before !== undefined) return `${text.slice(0, before)}${text.slice(member.end)}`;
  return `${text.slice(0, member.start)}${text.slice(member.end)}`;
}

/** 那一行里这个位置之前的空白（缩进） */
function lineIndentAt(text: string, index: number): string {
  return text.slice(lineStartAt(text, index), index);
}

/** 这个位置所在那一行的行首 */
function lineStartAt(text: string, index: number): number {
  return text.lastIndexOf("\n", index - 1) + 1;
}

/** 这个位置所在那一行的行尾（那个换行符的位置；末行没有换行就是文本末尾） */
function lineEndAt(text: string, index: number): number {
  const found = text.indexOf("\n", index);
  return found === -1 ? text.length : found;
}

/** 这个成员与对象的花括号在同一行（一行写完的那一种） */
function inline(text: string, root: JsoncNode, member: JsoncMember): boolean {
  return lineStartAt(text, member.start) <= root.start;
}

/** 紧跟在这个位置之后的那个逗号（中间只有空白与注释）；没有就是 `undefined` */
function commaAfter(text: string, from: number): number | undefined {
  let at = from;
  while (at < text.length) {
    const step = blank(text, at);
    if (step === undefined) break;
    at = step;
  }
  return text[at] === "," ? at : undefined;
}

/** 这个位置之前、同一个对象里最靠近它的那个逗号（中间只有空白与注释）；没有就是 `undefined` */
function commaBefore(text: string, from: number): number | undefined {
  let at = from - 1;
  while (at >= 0) {
    if (text[at] === ",") return at;
    if (!isBlank(text, at)) return undefined;
    at -= 1;
  }
  return undefined;
}

/** 这一格是空白或注释吗（往回扫的时候要跳过它们；`from` 是其中某一格） */
function isBlank(text: string, at: number): boolean {
  const char = text[at];
  if (char === " " || char === "\t" || char === "\n" || char === "\r") return true;
  // 注释里：往回扫时只要还在 `//` 那一行或 `/* */` 之间，就不算「别的东西」
  const lineStart = lineStartAt(text, at);
  if (text.slice(lineStart, at).includes("//")) return true;
  const opened = text.lastIndexOf("/*", at);
  return opened !== -1 && text.indexOf("*/", opened) > at;
}

/** 从 `at` 起跳过一个空白或一段注释之后的位置；不是这两样就交 `undefined` */
function blank(text: string, at: number): number | undefined {
  const char = text[at];
  if (char === " " || char === "\t" || char === "\n" || char === "\r") return at + 1;
  if (char === "/" && text[at + 1] === "/") {
    const end = text.indexOf("\n", at);
    return end === -1 ? text.length : end;
  }
  if (char === "/" && text[at + 1] === "*") {
    const end = text.indexOf("*/", at + 2);
    return end === -1 ? undefined : end + 2;
  }
  return undefined;
}

/** 语法不通：带着位置往上抛，外层折成 {@link JsoncError} */
class SyntaxProblem extends Error {
  constructor(readonly at: JsoncError) {
    super(at.message);
    this.name = "SyntaxProblem";
  }
}

/** 一个游标：读一格走一步，位置只往前走 */
class Reader {
  private at = 0;

  constructor(private readonly text: string) {}

  atEnd(): boolean {
    return this.at >= this.text.length;
  }

  fail(message: string): never {
    const lineStart = this.text.lastIndexOf("\n", this.at - 1) + 1;
    const line = this.text.slice(0, this.at).split("\n").length;
    throw new SyntaxProblem({ message, line, column: this.at - lineStart + 1 });
  }

  /** 跳过空白与注释 */
  skip(): void {
    for (;;) {
      const step = blank(this.text, this.at);
      if (step === undefined) return;
      this.at = step;
    }
  }

  value(): JsoncNode {
    this.skip();
    const char = this.text[this.at];
    if (char === undefined) this.fail("Unexpected end of the document");
    if (char === "{") return this.object();
    if (char === "[") return this.array();
    if (char === '"') return this.string();
    if (char === "-" || (char >= "0" && char <= "9")) return this.number();
    if (this.text.startsWith("true", this.at)) return this.literal("boolean", true, 4);
    if (this.text.startsWith("false", this.at)) return this.literal("boolean", false, 5);
    if (this.text.startsWith("null", this.at)) return this.literal("null", null, 4);
    return this.fail(`Unexpected character ${JSON.stringify(char)}`);
  }

  private object(): JsoncNode {
    const start = this.at;
    this.at += 1;
    const members: JsoncMember[] = [];
    this.skip();
    if (this.text[this.at] === "}") {
      this.at += 1;
      return { kind: "object", start, end: this.at, value: undefined, members, elements: [] };
    }
    for (;;) {
      this.skip();
      if (this.text[this.at] === "}") {
        // 尾逗号：上一个成员之后那个逗号已经吃掉了，这里认它
        this.at += 1;
        return { kind: "object", start, end: this.at, value: undefined, members, elements: [] };
      }
      if (this.text[this.at] !== '"') this.fail("Expected a double-quoted key");
      const key = this.string();
      this.skip();
      if (this.text[this.at] !== ":") this.fail("Expected \":\" after the key");
      this.at += 1;
      const value = this.value();
      members.push({ key: String(key.value), start: key.start, end: value.end, value });
      this.skip();
      if (this.text[this.at] === ",") {
        this.at += 1;
        continue;
      }
      if (this.text[this.at] === "}") {
        this.at += 1;
        return { kind: "object", start, end: this.at, value: undefined, members, elements: [] };
      }
      this.fail("Expected \",\" or \"}\"");
    }
  }

  private array(): JsoncNode {
    const start = this.at;
    this.at += 1;
    const elements: JsoncNode[] = [];
    this.skip();
    if (this.text[this.at] === "]") {
      this.at += 1;
      return { kind: "array", start, end: this.at, value: undefined, members: [], elements };
    }
    for (;;) {
      this.skip();
      if (this.text[this.at] === "]") {
        this.at += 1;
        return { kind: "array", start, end: this.at, value: undefined, members: [], elements };
      }
      elements.push(this.value());
      this.skip();
      if (this.text[this.at] === ",") {
        this.at += 1;
        continue;
      }
      if (this.text[this.at] === "]") {
        this.at += 1;
        return { kind: "array", start, end: this.at, value: undefined, members: [], elements };
      }
      this.fail("Expected \",\" or \"]\"");
    }
  }

  private string(): JsoncNode {
    const start = this.at;
    const end = closingQuote(this.text, start);
    if (end === undefined) this.fail("Unterminated string");
    const raw = this.text.slice(start, end + 1);
    let value: unknown;
    try {
      value = JSON.parse(raw) as unknown;
    } catch {
      this.fail("Invalid escape in the string");
    }
    this.at = end + 1;
    return { kind: "string", start, end: this.at, value, members: [], elements: [] };
  }

  private number(): JsoncNode {
    const start = this.at;
    const matched = /^-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?/.exec(this.text.slice(start));
    if (matched === null) this.fail("Invalid number");
    this.at = start + matched[0].length;
    return {
      kind: "number",
      start,
      end: this.at,
      value: Number(matched[0]),
      members: [],
      elements: [],
    };
  }

  private literal(kind: "boolean" | "null", value: unknown, length: number): JsoncNode {
    const start = this.at;
    this.at += length;
    return { kind, start, end: this.at, value, members: [], elements: [] };
  }
}

/** 这一格的字符串在哪儿收尾（跳过后面的转义）；没有收尾就是 `undefined` */
function closingQuote(text: string, from: number): number | undefined {
  let at = from + 1;
  while (at < text.length) {
    const char = text[at];
    if (char === "\\") {
      at += 2;
      continue;
    }
    if (char === '"') return at;
    if (char === "\n") return undefined;
    at += 1;
  }
  return undefined;
}
