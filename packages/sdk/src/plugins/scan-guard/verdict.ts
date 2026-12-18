/**
 * 扫盘的两条判据：拦「扫全盘 / 系统目录」（A）与「递归扫描没排除 `node_modules`」（B），
 * 入口只有 {@link scanVerdictOf} 这一个函数。
 *
 * | 判据 | 拦什么 | 放行什么 | 逃生窗口 |
 * |---|---|---|---|
 * | A 扫全盘 | 目标是 `/`、`~`、本会话目录的祖先、或者系统目录 | 本会话目录之下任何路径、本会话目录之外**具体的**目录 | 无 |
 * | B 没排除 node_modules | 递归扫描的动词而命令里没有那份排除写法 | 有排除写法、`rg`（默认尊重 `.gitignore`）、不递归的写法 | 命令里写着 {@link ALLOW_NODE_MODULES} |
 *
 * 两件事分开判：`find . -name x` 是被 B 拦下的（目标是本会话目录、A 不中招，可它是递归扫描），
 * `du -sh /tmp/xxx` 也是被 B 拦下的（那不是全盘，可 `du` 会一路走到底）。
 *
 * 粒度为**每一段**：先按 `;` `&&` `||` `|` 换行切段，每段认它自己那个动词，于是 `ls . && find /`
 * 的第二段照样中招。命令里带 `$` 或反引号的段认不出目标 —— 那不算放行，算「看不出目标」
 * （{@link Segment.opaque}），拒。
 *
 * 判别之前先看工具名：只有 {@link SCAN_COMMAND_TOOLS} 那三把读 `command`，`read` / `inspect_file` /
 * `write` 这些单文件的工具在这里一眼就过了，它们参数里的路径不参与判决。
 *
 * 这里会出什么错：把 A 写成「目标不在 cwd 之下就拒」，于是 `/tmp/xxx` 与兄弟项目也被拦掉 ——
 * 那些不是全盘扫描，而模型要在另一个目录里干活时只能绕过守卫（例如 `cd` 之后改用相对路径）。
 */
import { normalize, resolve } from "node:path";

/** B 那一档的逃生窗口：命令里出现这个字面量就放行（写成环境变量前缀或注释都认） */
export const ALLOW_NODE_MODULES = "ALLOW_NODE_MODULES";

/** 判决：`undefined` 放行，字符串是拒（那句话直接成为那条 tool 消息的正文，给模型读） */
export type ScanVerdict = string | undefined;

/** 会读 `command` 这三把工具；别的工具名一进来就放行 */
const SCAN_COMMAND_TOOLS: ReadonlySet<string> = new Set(["exec", "async_exec", "spawn"]);

/** 认作「扫描」的动词（怎么算递归算 {@link scanKindOf}） */
const SCAN_VERBS: ReadonlySet<string> = new Set(["find", "grep", "rg", "du", "ls", "tree", "fd"]);

/**
 * 系统目录（A 那一档明列的这几个）。`/tmp` 与 `/home` 不在这里：一个具体的 `/tmp/xxx` 是模型正当
 * 要读的位置，而 `/home` 这类「本会话目录的祖先」由那一条祖先判据管，不必在这里再写一遍。
 */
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

/** 判一次：按工具名、参数、本会话目录交回判决（判据全在这三样里，它不读盘、不问根） */
export function scanVerdictOf(name: string, args: unknown, cwd: string): ScanVerdict {
  if (!SCAN_COMMAND_TOOLS.has(name)) return undefined;
  const command = commandOf(args);
  // 参数里没有一条能读的命令：那是「参数给法不对」，由工具自己那一句 `expects "command" to be a
  // string` 回给模型；这里再拦一道就是同一件事的两句说法，模型也看不出该改哪一句
  if (command === undefined) return undefined;

  // `cd` 会在这一条命令里真的改掉后面那几段的相对路径，所以跟着它走：`cd / && find . -name x`
  // 里的 `.` 就是根（不跟的话它看起来就是本会话目录，那是白白放过一次全盘扫描）。
  // `cd` 自己说不出走到哪儿（`cd` 一个词、`cd -`、`cd $X`）时后面那些相对路径就没有可信的基准：
  // 把 `dir` 置成 `undefined`，后面那几段就按「看不出目标」拒掉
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

/**
 * `cd` 要去的那一格；`undefined` 是这一格说不出走到哪儿。
 *
 * 说不出走到哪儿的三种：`cd` 一个词（回用户主目录）、`cd -`（回上一次那个位置）、目标里有 `$`
 * 或反引号（要真跑起来才知道）。这三种下后面那几段的相对路径都没有可信的基准。
 */
function cdTargetOf(segment: Segment): string | undefined {
  const target = segment.args.find((arg) => !arg.startsWith("-"));
  if (target === undefined || /[$`]/.test(target)) return undefined;
  return target;
}

/** 一段命令解析出来的那几格 */
interface Segment {
  /** 这一段原文：拒绝那一句里照它写回去，模型认得出是哪一句被拦了 */
  readonly command: string;
  /** 这一段里有 `$` 或反引号：看不出目标，直接拒 */
  readonly opaque: boolean;
  /** 头一个词认出来的动词（跳过赋值前缀与 `sudo` 那种套一层的写法）；认不出就是 `undefined` */
  readonly verb: string | undefined;
  readonly args: readonly string[];
  /** 这一段算不算递归扫描（`find -maxdepth 1` 只看一层、`ls` 没有 `-R` 都不算）：B 那一档只看它 */
  readonly recursive: boolean;
}

/**
 * 一段的判决：先 A 再 B。
 *
 * A 判在逃生标记之前是有意的 —— 带着 {@link ALLOW_NODE_MODULES} 的全盘扫描照样拒，因为那个标记开
 * 的是「扫 node_modules」这一扇门，不是「扫整台机器」那一扇（全盘扫描在这里没有窗口）。
 */
function verdictOf(segment: Segment, cwd: string): ScanVerdict {
  // 不是认得的那个动词（`cat` / `echo` / `npm` 那些）就不是扫盘，这一档没有它的事
  if (segment.verb === undefined || !SCAN_VERBS.has(segment.verb)) return undefined;

  // A：扫全盘。它对「不递归」的那几种照样管 —— `ls /` 没有 `-R`，可它扫的仍是整个根
  const wholeDisk = targetsOf(segment).find((target) => isWholeDisk(target, cwd));
  if (wholeDisk !== undefined) return wholeDiskSentence(segment.command, wholeDisk);

  // B：递归扫描有没有排除 node_modules。不递归的那几种（`ls`、`grep -l`、`find -maxdepth 1`）到这儿就过了
  if (!segment.recursive) return undefined;
  if (segment.command.includes(ALLOW_NODE_MODULES)) return undefined;
  if (segment.verb === "rg")
    return ignoresNothing(segment.args) ? nodeModulesSentence(segment.command) : undefined;
  if (excludesNodeModules(segment)) return undefined;
  return nodeModulesSentence(segment.command);
}

/**
 * 这一段要扫哪几个位置：动词后面那些看起来像路径的词；一个都没给就是 `.`（shell 里
 * `find` / `grep -r` / `du` 都是「当前目录」，而当前目录正是本会话那一格）。
 *
 * 旗标跳过、带取值的旗标连同它那个取值一起跳过（`-name` 后面那个词是模式不是路径）。不追求与某个
 * shell 的语法一致：这里问的是「模型点名了哪些位置」，取全比取准更安全 —— 漏认一个位置就是放过一次
 * 全盘扫描。
 */
function targetsOf(segment: Segment): readonly string[] {
  const paths: string[] = [];
  // `grep` / `rg` / `fd` 头一个位置词是**要搜的那个模式**，不是路径：把它当路径问就多一次
  // 误判（`grep -r '/' .` 的那个模式看起来就跟根一样）。`-e` / `-f` 给过模式时那个位置词才是路径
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

/** 头一个位置词是模式的那几个动词（与 `grep -r <pattern> <path>` 同一个写法的那几份） */
const PATTERN_FIRST: ReadonlySet<string> = new Set(["grep", "rg", "fd"]);

/** 模式已经用 `-e` / `-f` 给过了（`grep -re x .` 那一种）：那么位置词全是路径 */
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

/** 旗标里后面跟一个取值的那几个：取值不当路径问，否则 `-name node_modules` 的取值会被当成目标 */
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

/**
 * 目标是不是「全盘」那一档：`/`、`~`、本会话目录的祖先、或者系统目录（含这些目录的祖先）。
 *
 * 相对路径按本会话那一格解析（shell 在这里就是这么读的），所以 `..` / `../..` 往上走也算得上 ——
 * 模型写 `find ../.. -name x` 时扫的正是别人的目录。
 *
 * `~` 只看字面那一格：`~` 是用户主目录（整台机器上属于这个用户的东西都在它下面），而 `~/子目录`
 * 是一个具体位置，不在这条判据里。主目录在盘上究竟是哪一条路径不影响这个判决，因此这里不去问
 * `Paths.homeDir` —— 问了也就是拿它比一次前缀。
 */
function isWholeDisk(target: string, cwd: string): boolean {
  if (target === "~" || target === "~/" || target === "$HOME" || target === "${HOME}") return true;
  if (target.startsWith("~")) return false;
  const absolute = normalize(resolve(cwd, target));
  if (absolute === "/") return true;
  if (isAncestorOf(absolute, normalize(resolve(cwd, ".")))) return true;
  // 系统目录自己、以及它们的祖先（`/usr` 中招，而 `/usr/share/doc` 是一个具体的子目录、不中招）
  return SYSTEM_DIRS.some((dir) => absolute === dir || isAncestorOf(absolute, dir));
}

/**
 * `ancestor` 是不是 `descendant` 上面的一层（两者不同）。
 *
 * 比的是折过的绝对路径再接一个分隔符：只比前缀的话 `/home/uby` 会被认成 `/home/ubuntu` 的祖先，
 * 那种误判会把一个正当的目录算成全盘。
 */
function isAncestorOf(ancestor: string, descendant: string): boolean {
  if (ancestor === "/") return descendant !== "/";
  return descendant.startsWith(`${ancestor}/`);
}

/**
 * 这一段算不算递归扫描（B 那一档只看它）：按动词各自的旗标认 —— `grep` 要 `-r` / `-R`（没有它就是
 * 按文件读，不是扫目录）、`ls` 要 `-R`、`find` 要没被 `-maxdepth 0|1` 按住，`du` / `tree` / `fd` /
 * `rg` 天生就是递归那一档。`rg` 也归递归，但它的排除判据是另一条（默认尊重 `.gitignore`，
 * 见 {@link ignoresNothing}）。
 */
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

/**
 * `rg` 那一档的例外：它默认尊重 `.gitignore`，`node_modules` 一般就在里面，所以那种写法放行；
 * 而 `-u` / `-uu` / `--no-ignore` 把这一层关掉了 —— 那是「连忽略规则都不看了」，等于把排除也关了。
 */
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

/**
 * 这一段自己有没有 `node_modules` 的排除写法。按「那个名字以排除的形态出现」认，不按「命令里提到过
 * `node_modules`」认：`grep -r node_modules .` 是**扫**这个名字（要的正是它），不是排除它。
 *
 * 那十来种形态逐个写清，因为每一种都是某个动词的排除语法，认漏一种就有一句正当的命令被拒；
 * `-name node_modules -prune` 要两个词都到（只有一个 `-name node_modules` 是把 `node_modules`
 * 当要找的名字）。
 */
function excludesNodeModules(segment: Segment): boolean {
  const text = segment.args.join(" ");
  return EXCLUSIONS.some((pattern) => pattern.test(text));
}

/** 排除写法那张表（正则；`--exclude-dir={node_modules,.git}` 那种括号写法一并认） */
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

/**
 * 把一条命令切成段：按 `;`、`&&`、`||`、`|`、换行切，每段认它头一个词那个动词（跳过 `VAR=x`
 * 赋值前缀与 `sudo` / `xargs` 这种套一层的写法）。
 *
 * 每段还看它整段原文有没有 `$` 或反引号：有就是「看不出目标」，那一段立 `opaque`，调用方直接拒。
 */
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

/** 套一层的写法：壳的装饰，不是动词（`sudo find /` 的动词是 `find`） */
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

/** 这一段那个动词：跳过 `FOO=1` 赋值前缀与 {@link PREFIXES}（连同它们自己的旗标）之后头一个词 */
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

/** 动词之后那几个词 */
function argsOf(words: readonly string[], verb: string): readonly string[] {
  const at = words.findIndex((word) => word.slice(word.lastIndexOf("/") + 1) === verb);
  return at < 0 ? [] : words.slice(at + 1);
}

/**
 * 按 shell 的词法粗切一遍：引号里的空格不算分隔，反斜杠转义下一个字符。
 *
 * 不引一个 shell 解析器：这里要判的只是「哪几个词是路径、有没有那个排除写法」，引一份解析器只会
 * 多出一份读法，而模型手里那个 shell 与它的差别要在判决里解释。`$(…)` 与反引号那两种粗切不出来，
 * 它们由 `opaque` 那一格挡在上面。
 */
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

/**
 * 这条调用里那条命令的原文。`exec` / `async_exec` / `spawn` 三把工具的参数表上它都叫 `command`，
 * 所以只看这一格；它不是字符串（没给、或者给了一个数）就交回 `undefined`。
 */
function commandOf(args: unknown): string | undefined {
  if (typeof args !== "object" || args === null) return undefined;
  const command = (args as { command?: unknown }).command;
  return typeof command === "string" ? command : undefined;
}

/**
 * A 那句：扫全盘 / 系统目录。
 *
 * 扫的是什么（照模型写的那一段原样回它）、为什么不许（读整块盘会把磁盘与这一台的内存读垮）、
 * 怎么办（把目标写成本会话目录，或者一个具体的子目录）三样都在句子里。这一档没有窗口：全盘扫描
 * 在这里没有正当理由，要扫就把目标写明确。
 */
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

/**
 * B 那句：递归扫描没排除 `node_modules`。
 *
 * 三样都在句子里，而且改法的写法就写着（模型看得见才知道怎么过）：扫的是哪一段、缺了什么
 * （`node_modules` 没排除）、照这个改（六个动词各一份能直接抄的写法），以及确实要扫它时写在命令里的
 * 那个标记 {@link ALLOW_NODE_MODULES}。末尾那一句教的是窄写法 —— 要读某个包就指到那一个，或直接
 * `read` 那个文件。
 */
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

/**
 * 解析不出来那句：这一段里有 `$` 或反引号，看不出目标、也看不出排没排。让它把话说清（写明的路径
 * 与写明的排除），那不是一刀切 —— 它改成一句写明写法就过得了。
 */
function opaqueSentence(command: string): string {
  return (
    `Blocked: "${command}" cannot be checked — it contains a variable or command substitution, so ` +
    `neither the scan target nor whether node_modules is excluded can be read. Write it out with ` +
    `explicit paths and explicit exclusions (e.g. grep -r --exclude-dir=node_modules <pattern> ./src), ` +
    `and put ${ALLOW_NODE_MODULES} in the command if you really need to scan node_modules.`
  );
}
