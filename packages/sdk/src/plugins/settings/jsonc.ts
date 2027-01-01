export interface JsoncNode {
  readonly kind: "object" | "array" | "string" | "number" | "boolean" | "null";
  readonly start: number;
  readonly end: number;

  readonly value: unknown;

  readonly members: readonly JsoncMember[];

  readonly elements: readonly JsoncNode[];
}

export interface JsoncMember {
  readonly key: string;
  readonly start: number;
  readonly end: number;
  readonly value: JsoncNode;
}

export interface JsoncError {
  readonly source: string;
  readonly params?: Record<string, string | number>;
  readonly line: number;
  readonly column: number;
}

export type JsoncParse =
  | { readonly ok: true; readonly root: JsoncNode }
  | { readonly ok: false; readonly error: JsoncError };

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

export function memberOf(root: JsoncNode, key: string): JsoncMember | undefined {
  return root.members.find((member) => member.key === key);
}

export function withValueIn(text: string, member: JsoncMember, value: unknown): string {
  return `${text.slice(0, member.value.start)}${JSON.stringify(value)}${text.slice(member.value.end)}`;
}

export function withMemberKeyRenamed(text: string, member: JsoncMember, key: string): string {
  const keyEnd = closingQuote(text, member.start);
  if (keyEnd === undefined) return text;
  const written = JSON.stringify(key);
  if (text.slice(member.start, keyEnd + 1) === written) return text;
  return `${text.slice(0, member.start)}${written}${text.slice(keyEnd + 1)}`;
}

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

  const sameLine = lineStartAt(text, last.start) <= root.start;
  const memberIndent = sameLine
    ? `${lineIndentAt(text, root.start)}  `
    : lineIndentAt(text, last.start);
  if (comma !== undefined) {
    const at = comma + 1;
    return `${text.slice(0, at)}\n${memberIndent}${written},${text.slice(at)}`;
  }
  const at = last.end;
  return `${text.slice(0, at)},\n${memberIndent}${written}${text.slice(at)}`;
}

export function withMemberRemoved(text: string, member: JsoncMember): string {
  const from = lineStartAt(text, member.start);
  const to = lineEndAt(text, member.end);
  const head = text.slice(from, member.start);
  const comma = commaAfter(text, member.end);
  const tail = text.slice(comma === undefined ? member.end : comma + 1, to);
  if (head.trim() === "" && tail.trim() === "") {
    return `${text.slice(0, from)}${text.slice(Math.min(to + 1, text.length))}`;
  }

  if (comma !== undefined) {
    let end = comma + 1;
    while (text[end] === " " || text[end] === "\t") end += 1;
    return `${text.slice(0, member.start)}${text.slice(end)}`;
  }
  const before = commaBefore(text, member.start);
  if (before !== undefined) return `${text.slice(0, before)}${text.slice(member.end)}`;
  return `${text.slice(0, member.start)}${text.slice(member.end)}`;
}

function lineIndentAt(text: string, index: number): string {
  return text.slice(lineStartAt(text, index), index);
}

function lineStartAt(text: string, index: number): number {
  return text.lastIndexOf("\n", index - 1) + 1;
}

function lineEndAt(text: string, index: number): number {
  const found = text.indexOf("\n", index);
  return found === -1 ? text.length : found;
}

function commaAfter(text: string, from: number): number | undefined {
  let at = from;
  while (at < text.length) {
    const step = blank(text, at);
    if (step === undefined) break;
    at = step;
  }
  return text[at] === "," ? at : undefined;
}

function commaBefore(text: string, from: number): number | undefined {
  let at = from - 1;
  while (at >= 0) {
    if (text[at] === ",") return at;
    if (!isBlank(text, at)) return undefined;
    at -= 1;
  }
  return undefined;
}

function isBlank(text: string, at: number): boolean {
  const char = text[at];
  if (char === " " || char === "\t" || char === "\n" || char === "\r") return true;

  const lineStart = lineStartAt(text, at);
  if (text.slice(lineStart, at).includes("//")) return true;
  const opened = text.lastIndexOf("/*", at);
  return opened !== -1 && text.indexOf("*/", opened) > at;
}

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

class SyntaxProblem extends Error {
  constructor(readonly at: JsoncError) {
    super(at.source);
    this.name = "SyntaxProblem";
  }
}

class Reader {
  private at = 0;

  constructor(private readonly text: string) {}

  atEnd(): boolean {
    return this.at >= this.text.length;
  }

  fail(source: string, params?: Record<string, string | number>): never {
    const lineStart = this.text.lastIndexOf("\n", this.at - 1) + 1;
    const line = this.text.slice(0, this.at).split("\n").length;
    throw new SyntaxProblem({
      source,
      ...(params === undefined ? {} : { params }),
      line,
      column: this.at - lineStart + 1,
    });
  }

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
    return this.fail("Unexpected character {char}", { char: JSON.stringify(char) });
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
        this.at += 1;
        return { kind: "object", start, end: this.at, value: undefined, members, elements: [] };
      }
      if (this.text[this.at] !== '"') this.fail("Expected a double-quoted key");
      const key = this.string();
      this.skip();
      if (this.text[this.at] !== ":") this.fail('Expected ":" after the key');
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
      this.fail('Expected "," or "}"');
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
      this.fail('Expected "," or "]"');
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
