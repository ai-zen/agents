import { readdir, readFile } from "node:fs/promises";
import { passThrough, type Translator } from "../../app/translator/index.js";
import { join } from "node:path";

import { describe } from "../../app/document.js";
import type { Log } from "../../app/ports.js";

interface SkillFrontmatter {
  readonly name?: string;
  readonly description?: string;
  readonly license?: string;
  readonly compatibility?: string;
  readonly metadata?: Readonly<Record<string, string>>;
}

interface SkillProblem {
  readonly field: string;
  readonly message: string;
}

export interface SkillInfo {
  readonly id: string;
  readonly name: string;

  readonly description: string;
  readonly content: string;

  readonly dirPath: string;
  readonly license?: string;
  readonly compatibility?: string;
  readonly metadata?: Readonly<Record<string, string>>;

  readonly problems: readonly SkillProblem[];
}

export async function discoverSkills(
  dirs: readonly string[],
  log: Log,
  t: Translator = passThrough,
): Promise<SkillInfo[]> {
  const seen = new Set<string>();
  const skills: SkillInfo[] = [];

  for (const dir of dirs) {
    for (const id of (await skillDirsIn(dir)).sort()) {
      if (seen.has(id)) continue;
      const skill = await readSkill(dir, id, log, t);
      if (skill === undefined) continue;
      seen.add(id);
      skills.push(skill);
    }
  }

  return skills;
}

async function skillDirsIn(dir: string): Promise<string[]> {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  } catch {
    return [];
  }
}

async function readSkill(
  root: string,
  id: string,
  log: Log,
  t: Translator,
): Promise<SkillInfo | undefined> {
  const dirPath = join(root, id);
  let content: string;
  try {
    content = await readFile(join(dirPath, "SKILL.md"), "utf-8");
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException | undefined)?.code !== "ENOENT") {
      log.warn(
        t('Could not read skill "{file}": {why}', {
          file: join(dirPath, "SKILL.md"),
          why: describe(cause),
        }),
      );
    }
    return undefined;
  }

  const frontmatter = parseFrontmatter(content);

  const problems = validateSkill(id, frontmatter, t);
  for (const problem of problems) {
    log.warn(
      t("[skills] {id}: {field} — {why}", { id, field: problem.field, why: problem.message }),
    );
  }
  const name = frontmatter.name;
  if (name === undefined || name === "") return undefined;

  return {
    id,
    name,
    description: frontmatter.description ?? "",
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

function parseFrontmatter(content: string): SkillFrontmatter {
  const match = content.match(/^---\n([\s\S]*?)\n---/);
  if (match === null) return {};

  const found: {
    name?: string;
    description?: string;
    license?: string;
    compatibility?: string;
    metadata?: Record<string, string>;
  } = {};

  const lines = match[1].split("\n");
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];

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

function stripQuotes(value: string): string {
  const quoted =
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"));
  return quoted && value.length >= 2 ? value.slice(1, -1) : value;
}

const VALID_NAME_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;

const SKILL_NAME_MAX_CHARS = 64;
const SKILL_DESCRIPTION_MAX_CHARS = 1024;
const SKILL_COMPATIBILITY_MAX_CHARS = 500;

function validateSkill(id: string, frontmatter: SkillFrontmatter, t: Translator): SkillProblem[] {
  const problems: SkillProblem[] = [];

  const name = frontmatter.name ?? "";
  if (name === "") {
    problems.push({ field: "name", message: t("Must be present and non-empty") });
  } else {
    if (name.length > SKILL_NAME_MAX_CHARS) {
      problems.push({
        field: "name",
        message: t("Exceeds 64 characters (currently {count})", { count: name.length }),
      });
    }
    if (!VALID_NAME_RE.test(name)) {
      problems.push({
        field: "name",
        message: t(
          '"{name}" is not valid: only lowercase letters, digits and hyphens are allowed, and it must not start, end or contain consecutive hyphens',
          { name },
        ),
      });
    }
    if (name !== id) {
      problems.push({
        field: "name",
        message: t('"{name}" does not match the directory name "{id}"', { name, id }),
      });
    }
  }

  const description = frontmatter.description ?? "";
  if (description === "") {
    problems.push({ field: "description", message: t("Must be present and non-empty") });
  } else if (description.length > SKILL_DESCRIPTION_MAX_CHARS) {
    problems.push({
      field: "description",
      message: t("Exceeds 1024 characters (currently {count})", { count: description.length }),
    });
  }

  const compatibility = frontmatter.compatibility;
  if (compatibility !== undefined && compatibility.length > SKILL_COMPATIBILITY_MAX_CHARS) {
    problems.push({
      field: "compatibility",
      message: t("Exceeds 500 characters (currently {count})", { count: compatibility.length }),
    });
  }

  return problems;
}
