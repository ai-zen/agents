import { normalize, resolve } from "node:path";

export const ALLOW_NODE_MODULES = "ALLOW_NODE_MODULES";

export type ScanVerdict = string | undefined;

const SCAN_COMMAND_TOOLS: ReadonlySet<string> = new Set(["exec", "async_exec", "spawn"]);

const SCAN_VERBS: ReadonlySet<string> = new Set(["find", "grep", "rg", "du", "ls", "tree", "fd"]);

const SYSTEM_DIRS: readonly string[] = [
  "/usr",
  "/var",
  "/etc",
  "/bin",
  "/lib",
  "/opt",
  "/proc",
  "/sys",
];

export function scanVerdictOf(name: string, args: unknown, cwd: string): ScanVerdict {
  if (!SCAN_COMMAND_TOOLS.has(name)) return undefined;
  const command = commandOf(args);

  if (command === undefined) return undefined;

  let dir: string | undefined = cwd;
  for (const segment of segmentsOf(command)) {
    if (segment.verb === "cd") {
      const to = cdTargetOf(segment);
      dir = to === undefined ? undefined : resolve(cwd, to);
      continue;
    }
    if (segment.verb === undefined || !SCAN_VERBS.has(segment.verb)) continue;
    if (segment.opaque) return opaqueSentence(segment.command);
    if (dir === undefined) return opaqueSentence(segment.command);
    const refused = verdictOf(segment, dir);
    if (refused !== undefined) return refused;
  }
  return undefined;
}

function cdTargetOf(segment: Segment): string | undefined {
  const target = segment.args.find((arg) => !arg.startsWith("-"));
  if (target === undefined || /[$`]/.test(target)) return undefined;
  return target;
}

interface Segment {

  readonly command: string;

  readonly opaque: boolean;

  readonly verb: string | undefined;
  readonly args: readonly string[];

  readonly recursive: boolean;
}

function verdictOf(segment: Segment, cwd: string): ScanVerdict {

  if (segment.verb === undefined || !SCAN_VERBS.has(segment.verb)) return undefined;

  const wholeDisk = targetsOf(segment).find((target) => isWholeDisk(target, cwd));
  if (wholeDisk !== undefined) return wholeDiskSentence(segment.command, wholeDisk);

  if (!segment.recursive) return undefined;
  if (segment.command.includes(ALLOW_NODE_MODULES)) return undefined;
  if (segment.verb === "rg")
    return ignoresNothing(segment.args) ? nodeModulesSentence(segment.command) : undefined;
  if (excludesNodeModules(segment)) return undefined;
  return nodeModulesSentence(segment.command);
}

function targetsOf(segment: Segment): readonly string[] {
  const paths: string[] = [];

  let patternPending = PATTERN_FIRST.has(segment.verb ?? "") && !hasPatternFlag(segment);
  for (let at = 0; at < segment.args.length; at += 1) {
    const arg = segment.args[at]!;
    if (arg.startsWith("-")) {
      if (TAKES_VALUE.has(arg)) at += 1;
      continue;
    }
    if (patternPending) {
      patternPending = false;
      continue;
    }
    paths.push(arg);
  }
  return paths.length === 0 ? ["."] : paths;
}

const PATTERN_FIRST: ReadonlySet<string> = new Set(["grep", "rg", "fd"]);

function hasPatternFlag(segment: Segment): boolean {
  return segment.args.some(
    (arg) =>
      arg === "-e" ||
      arg === "-f" ||
      arg.startsWith("-e") ||
      arg.startsWith("-f") ||
      arg === "--regexp" ||
      arg === "--file" ||
      arg.startsWith("--regexp=") ||
      arg.startsWith("--file="),
  );
}

const TAKES_VALUE: ReadonlySet<string> = new Set([
  "-e",
  "-f",
  "-m",
  "-A",
  "-B",
  "-C",
  "-name",
  "-iname",
  "-path",
  "-type",
  "-maxdepth",
  "-mindepth",
  "-I",
  "-X",
  "--exclude",
  "--exclude-dir",
  "--ignore",
  "--max-depth",
]);

function isWholeDisk(target: string, cwd: string): boolean {
  if (target === "~" || target === "~/" || target === "$HOME" || target === "${HOME}") return true;
  if (target.startsWith("~")) return false;
  const absolute = normalize(resolve(cwd, target));
  if (absolute === "/") return true;
  if (isAncestorOf(absolute, normalize(resolve(cwd, ".")))) return true;

  return SYSTEM_DIRS.some((dir) => absolute === dir || isAncestorOf(absolute, dir));
}

function isAncestorOf(ancestor: string, descendant: string): boolean {
  if (ancestor === "/") return descendant !== "/";
  return descendant.startsWith(`${ancestor}/`);
}

function scanKindOf(verb: string, args: readonly string[]): boolean {
  if (!SCAN_VERBS.has(verb)) return false;
  switch (verb) {
    case "grep":
      return args.some((arg) => /^-[a-zA-Z]*[rR]/.test(arg) || arg === "--recursive");
    case "ls":
      return args.some((arg) => /^-[a-zA-Z]*R/.test(arg) || arg === "--recursive");
    case "find": {
      const at = args.indexOf("-maxdepth");
      const depth = at < 0 ? undefined : Number(args[at + 1]);
      return depth === undefined || !Number.isFinite(depth) || depth > 1;
    }
    default:
      return true;
  }
}

function ignoresNothing(args: readonly string[]): boolean {
  return args.some(
    (arg) =>
      arg === "-u" ||
      /^-[a-zA-Z]*u{2,}/.test(arg) ||
      arg === "--no-ignore" ||
      arg === "--no-ignore-vcs" ||
      arg === "--no-ignore-parent",
  );
}

function excludesNodeModules(segment: Segment): boolean {
  const text = segment.args.join(" ");
  return EXCLUSIONS.some((pattern) => pattern.test(text));
}

const EXCLUSIONS: readonly RegExp[] = [
  /--exclude-dir=(\{[^}]*\bnode_modules\b[^}]*\}|node_modules\b)/,
  /--exclude-dir[= ]node_modules\b/,
  /--exclude=node_modules\b/,
  /--exclude[= ]node_modules\b/,
  /--ignore=node_modules\b/,
  /--ignore[= ]node_modules\b/,
  /-I[= ]node_modules\b/,
  /-name\s+node_modules\b[^|;&]*-prune\b/,
  /-prune\b[^|;&]*-name\s+node_modules\b/,
  /-not\s+-path\b[^|;&]*node_modules/,
  /-path\s+\*?\/node_modules\/\*/,
];

function segmentsOf(command: string): readonly Segment[] {
  const segments: Segment[] = [];
  for (const piece of command.split(/\r?\n|&&|\|\||[;|]/)) {
    const text = piece.trim();
    if (text === "") continue;
    const words = shellWords(text);
    const verb = verbOf(words);
    const args = verb === undefined ? [] : argsOf(words, verb);
    segments.push({
      command: text,
      opaque: /[$`]/.test(text),
      verb,
      args,
      recursive: verb !== undefined && scanKindOf(verb, args),
    });
  }
  return segments;
}

const PREFIXES: ReadonlySet<string> = new Set([
  "sudo",
  "doas",
  "time",
  "env",
  "nice",
  "xargs",
  "command",
  "exec",
  "nohup",
]);

function verbOf(words: readonly string[]): string | undefined {
  for (let at = 0; at < words.length; at += 1) {
    const word = words[at]!;
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(word)) continue;
    if (PREFIXES.has(word)) {
      while (at + 1 < words.length && words[at + 1]!.startsWith("-")) at += 1;
      continue;
    }
    return word.slice(word.lastIndexOf("/") + 1);
  }
  return undefined;
}

function argsOf(words: readonly string[], verb: string): readonly string[] {
  const at = words.findIndex((word) => word.slice(word.lastIndexOf("/") + 1) === verb);
  return at < 0 ? [] : words.slice(at + 1);
}

function shellWords(text: string): readonly string[] {
  const words: string[] = [];
  let current = "";
  let quote: string | undefined;
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at]!;
    if (quote !== undefined) {
      if (char === quote) {
        quote = undefined;
        continue;
      }
      if (char === "\\" && quote === '"' && at + 1 < text.length) {
        at += 1;
        current += text[at]!;
        continue;
      }
      current += char;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === "\\" && at + 1 < text.length) {
      at += 1;
      current += text[at]!;
      continue;
    }
    if (char === " " || char === "\t") {
      if (current !== "") words.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  if (current !== "") words.push(current);
  return words;
}

function commandOf(args: unknown): string | undefined {
  if (typeof args !== "object" || args === null) return undefined;
  const command = (args as { command?: unknown }).command;
  return typeof command === "string" ? command : undefined;
}

function wholeDiskSentence(command: string, target: string): string {
  const what =
    target === "/"
      ? "the root of the filesystem"
      : target === "~" || target.startsWith("~")
        ? "your home directory"
        : `${target} (a system directory or a parent of this session's directory)`;
  return (
    `Blocked: "${command}" scans ${what} — a whole-disk scan is not allowed here: it reads the whole ` +
    `disk and this machine (2 cores, 1.9 GB of memory) falls over. Name a path inside this session's ` +
    `directory instead, such as "." or one specific subdirectory that really holds what you need.`
  );
}

function nodeModulesSentence(command: string): string {
  return (
    `Blocked: "${command}" is a recursive scan that does not exclude node_modules — walking every ` +
    `node_modules tree is what this guard is here for. Exclude it in the command itself: ` +
    `grep -r --exclude-dir=node_modules …; find … -name node_modules -prune; du --exclude=node_modules; ` +
    `ls -R --ignore=node_modules; tree -I node_modules; fd --exclude node_modules. ` +
    `If you really need to scan node_modules, put ${ALLOW_NODE_MODULES} in the command ` +
    `(e.g. ${ALLOW_NODE_MODULES}=1 grep -r <pattern> . or a trailing "# ${ALLOW_NODE_MODULES}" comment). ` +
    `To read one package, point at it: grep -r --include='*.js' <pattern> node_modules/<package>.`
  );
}

function opaqueSentence(command: string): string {
  return (
    `Blocked: "${command}" cannot be checked — it contains a variable or command substitution, so ` +
    `neither the scan target nor whether node_modules is excluded can be read. Write it out with ` +
    `explicit paths and explicit exclusions (e.g. grep -r --exclude-dir=node_modules <pattern> ./src), ` +
    `and put ${ALLOW_NODE_MODULES} in the command if you really need to scan node_modules.`
  );
}
