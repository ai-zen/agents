/**
 * 技能的发现：扫那几个目录、解析一份 `SKILL.md` 开头的 frontmatter、校验并记一句。
 *
 * 纯读盘：不碰 `App`、不知道权限、不知道模型 —— 哪几个目录由调用方给（近的在前），收不收只由盘上
 * 的字节决定。三条产品事实落在这一段里：
 *
 * - **一个技能是一个目录**，目录名就是它的 `id`，里面必须有 `SKILL.md`；`name` 是它自己声明的名字，
 *   与目录名不一致只记一句（`id` 才是身份，装配、权限、点名都用它）；
 * - **多层目录按优先级从高到低传进来，同名技能先到先得**：近层那一份说了算，远层那份连读都不读；
 * - **合规校验不过只记一句，不拦收录** —— 校验是告诉人哪里写错了，不是准入。
 *
 * 唯一的例外是没有 `name` 的那一份：它不是技能，发现时跳过（旧版 `discover.ts` 的
 * `if (!fm.name) return null`，`docs/skills.md` 的原话是「没有 `name` 的文件不会被当成技能」）。
 *
 * 这里会出什么错：把「这个目录里读不出 `SKILL.md`」当成「这个名字被占住了」—— 近层一个空目录会把
 * 远层那份真技能挡在外面，而界面上只说「这个技能不存在」。
 */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import { stderrLog, type Log } from "../../app/ports.js";

/** `SKILL.md` 开头那段 YAML 里本仓认的那几格；其余格一律原样不解析 */
export interface SkillFrontmatter {
  readonly name?: string;
  readonly description?: string;
  readonly license?: string;
  readonly compatibility?: string;
  readonly metadata?: Readonly<Record<string, string>>;
  /**
   * 盘上写着「支持 subagent」：这个技能可以被整件事派出去，由一次性执行体跑完只交回结果。
   * 消费者是 `skills/CallSkillSubAgentTool.ts`。
   */
  readonly subAgent?: boolean;
}

/** 合规校验里的一句：哪一格、为什么。它只进日志，不拦收录 */
export interface SkillProblem {
  readonly field: string;
  readonly message: string;
}

/**
 * 一个技能的全部。`id` 是目录名（身份），`name` 来自 frontmatter，两者不一致时只记一句。
 * `content` 是 `SKILL.md` 的全文（含 frontmatter）：模型点名要它的时候，这一份原样进上下文。
 */
export interface SkillInfo {
  readonly id: string;
  readonly name: string;
  /** 没有 `description` 时是空串（那一份照样收录，只是模型在清单里读到一条空的） */
  readonly description: string;
  readonly subAgent: boolean;
  readonly content: string;
  /** `SKILL.md` 所在目录的绝对路径：正文里写「读 references/x.md」时，模型靠它知道去哪读 */
  readonly dirPath: string;
  readonly license?: string;
  readonly compatibility?: string;
  readonly metadata?: Readonly<Record<string, string>>;
  /** 收录时留下的那几句合规问题（每一句也各写过一行 stderr）；空数组表示没毛病 */
  readonly problems: readonly SkillProblem[];
}

/**
 * 扫多个目录里的技能。目录按优先级从高到低传入，同名技能靠前的目录优先（先到先得）。
 *
 * 不存在的目录、读不出 `SKILL.md` 的目录、没有 `name` 的那一份都只是「这里没有技能」：一个新建的
 * 数据根本来就没有 `skills/`，那不是错。一个目录在同一趟里最多贡献一个技能。
 */
export async function discoverSkills(
  dirs: readonly string[],
  /**
   * 日志那一格。缺省是 sdk 那一份默认实现（stderr）—— `plugins/handoff/` 那一处调用点还没跟着换，
   * 它换过去之后这一格就该必给。
   */
  log: Log = stderrLog,
): Promise<SkillInfo[]> {
  const seen = new Set<string>();
  const skills: SkillInfo[] = [];

  for (const dir of dirs) {
    // 按名字排一遍：`readdir` 不保证次序，同一份目录扫两次给出同一个结果才好对账
    for (const id of (await skillDirsIn(dir)).sort()) {
      // 近层那份读成功了才占住名字：远层同名的这一份连 `SKILL.md` 都不读
      if (seen.has(id)) continue;
      const skill = await readSkill(dir, id, log);
      if (skill === undefined) continue;
      seen.add(id);
      skills.push(skill);
    }
  }

  return skills;
}

/** 一个目录下的子目录名（只有目录才是技能的候选）；读不出来就是空的 —— 不存在的目录不是错 */
async function skillDirsIn(dir: string): Promise<string[]> {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  } catch {
    return [];
  }
}

/**
 * 读一个技能：`<root>/<id>/SKILL.md`。
 * 读不到就交回 `undefined`（这个目录不算占了 `id` 这个名字）；读到了就校验并记一句，
 * 收录与否最后只看有没有 `name`。
 */
async function readSkill(root: string, id: string, log: Log): Promise<SkillInfo | undefined> {
  const dirPath = join(root, id);
  let content: string;
  try {
    content = await readFile(join(dirPath, "SKILL.md"), "utf-8");
  } catch {
    return undefined;
  }

  const frontmatter = parseFrontmatter(content);
  // 先校验再判收录：没有 `name` 的那一份也要留下「为什么没算它」那一句，否则界面上只剩
  // 「目录在那儿、技能不在」的空白
  const problems = validateSkill(id, frontmatter);
  for (const problem of problems) {
    log.warn(`[skills] ${id}: ${problem.field} — ${problem.message}`);
  }
  const name = frontmatter.name;
  if (name === undefined || name === "") return undefined;

  return {
    id,
    name,
    description: frontmatter.description ?? "",
    subAgent: frontmatter.subAgent ?? false,
    content,
    dirPath,
    ...(frontmatter.license === undefined ? {} : { license: frontmatter.license }),
    ...(frontmatter.compatibility === undefined
      ? {}
      : { compatibility: frontmatter.compatibility }),
    ...(frontmatter.metadata === undefined ? {} : { metadata: frontmatter.metadata }),
    problems,
  };
}

/**
 * 解析开头那段 YAML 里的那几格。没有 frontmatter 就是空的 —— 于是也没有 `name`，那一份不收录。
 *
 * 只认 `\n` 分段（旧版同一处）：一份用 `\r\n` 写的 `SKILL.md` 在这里读不出 frontmatter，因而也
 * 不会被当成技能。
 */
export function parseFrontmatter(content: string): SkillFrontmatter {
  const match = content.match(/^---\n([\s\S]*?)\n---/);
  if (match === null) return {};

  const found: {
    name?: string;
    description?: string;
    license?: string;
    compatibility?: string;
    metadata?: Record<string, string>;
    subAgent?: boolean;
  } = {};

  const lines = match[1].split("\n");
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];

    // `metadata:` 下面那一段是缩进两格的键值对，单独收一遍
    if (/^metadata:\s*$/.test(line)) {
      const metadata: Record<string, string> = {};
      i += 1;
      while (i < lines.length) {
        const sub = lines[i].match(/^ {2}(\S+):\s*(.*)/);
        if (sub === null) break;
        metadata[sub[1]] = stripQuotes(sub[2].trim());
        i += 1;
      }
      if (Object.keys(metadata).length > 0) found.metadata = metadata;
      continue;
    }

    const entry = line.match(/^(\S+):\s*(.*)/);
    if (entry !== null) {
      const value = entry[2].trim();
      switch (entry[1]) {
        case "name":
          found.name = value;
          break;
        case "description":
          found.description = value;
          break;
        // 盘上那一格写的是 `sub-agent`（旧版解析就在这一格，
        // `reference/agents/packages/sdk/src/scope/plugins/skills/discover.ts:181-182`）。旧版只认
        // 逐字 `true`，所以 `sub-agent: "true"`（带引号）与驼峰那种键名在它那里都读成「没标」——
        // 技能明明标了支持派活，枚举里却没有它。两种键名、两种写值都在这里认
        case "sub-agent":
        case "subAgent":
          found.subAgent = stripQuotes(value) === "true";
          break;
        case "license":
          found.license = value;
          break;
        case "compatibility":
          found.compatibility = value;
          break;
      }
    }
    i += 1;
  }

  return found;
}

/** 去掉一层成对引号（`owner: "platform"` 与 `owner: platform` 是同一个值） */
function stripQuotes(value: string): string {
  const quoted =
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"));
  return quoted && value.length >= 2 ? value.slice(1, -1) : value;
}

/** 名字那一条规范：小写字母与数字，用连字符分隔，不能有连续连字符 */
const VALID_NAME_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/**
 * 规范那几条，一条一句话。谁读谁决定要不要管：发现这一层只记，不拦收录。
 * 目录名与 `name` 不一致也在这里 —— 那是「写错了」，不是「不能用」。
 */
export function validateSkill(id: string, frontmatter: SkillFrontmatter): SkillProblem[] {
  const problems: SkillProblem[] = [];

  const name = frontmatter.name ?? "";
  if (name === "") {
    problems.push({ field: "name", message: "Must be present and non-empty" });
  } else {
    if (name.length > 64) {
      problems.push({
        field: "name",
        message: `Exceeds 64 characters (currently ${name.length})`,
      });
    }
    if (!VALID_NAME_RE.test(name)) {
      problems.push({
        field: "name",
        message: `"${name}" is not valid: only lowercase letters, digits and hyphens are allowed, and it must not start, end or contain consecutive hyphens`,
      });
    }
    if (name !== id) {
      problems.push({
        field: "name",
        message: `"${name}" does not match the directory name "${id}"`,
      });
    }
  }

  const description = frontmatter.description ?? "";
  if (description === "") {
    problems.push({ field: "description", message: "Must be present and non-empty" });
  } else if (description.length > 1024) {
    problems.push({
      field: "description",
      message: `Exceeds 1024 characters (currently ${description.length})`,
    });
  }

  const compatibility = frontmatter.compatibility;
  if (compatibility !== undefined && compatibility.length > 500) {
    problems.push({
      field: "compatibility",
      message: `Exceeds 500 characters (currently ${compatibility.length})`,
    });
  }

  return problems;
}

