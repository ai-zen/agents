/**
 * 工具输出上限的骨架：判定、落盘、警告三件事都由工具以回调给出，骨架只管这个顺序。
 *
 * 判定留在工具手里，是因为各工具的口径不一样（`exec` 算的是 stdout 与 stderr 合计，`ls` 算的是
 * 那份 JSON 的长度），把它们塞进骨架就得给骨架加一堆开关；而落盘与警告的口径各工具一致，
 * 所以只落这一份。
 * 这里会出什么错：在工具里各自拼一份落盘路径，同一次调用的两个文件会互相覆盖，或者两次调用
 * 落到同一个目录里，后一次把前一次的结果盖掉。
 */
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** 待落盘的一个文件：文件名（不含目录）与内容 */
export interface GuardDumpFile {
  readonly name: string;
  readonly content: string;
}

/** 警告那一句拿到的落盘结果；没落盘（工具没给 `dump`）时 `dir` 是 null、`files` 是空的 */
export interface GuardWarningContext {
  readonly dir: string | null;
  readonly files: Readonly<Record<string, string>>;
}

export interface OutputGuardOptions<T> {
  /** 工具名：落盘目录按它命名，模型从路径上也看得出这是哪一次调用 */
  readonly tool: string;
  /** 工具本应返回的完整内容 */
  readonly content: T;
  /** 超限判定；上限由工具自己读配置，骨架不传参 */
  readonly isOverLimit: (content: T) => boolean;
  /** 落盘的内容组织；不给就是「只警告、不落盘」（`read` 走这一条） */
  readonly dump?: (dir: string, content: T) => readonly GuardDumpFile[];
  /** 超限时交回给模型的那一段正文 */
  readonly buildWarning: (ctx: GuardWarningContext) => string;
}

/**
 * 超限就把正文换成一句警告，没超限原样交回。
 * 每次调用一个独立目录，两次调用之间互不覆盖；不做自清理，交给系统对临时目录的清理策略。
 * 这里会出什么错：落盘失败（磁盘满、没有权限）被吞掉，模型会照着一条指向不存在的文件的路径去读。
 */
export async function guardOutput<T>(options: OutputGuardOptions<T>): Promise<T | string> {
  const { tool, content, isOverLimit, dump, buildWarning } = options;

  if (!isOverLimit(content)) return content;
  if (dump === undefined) return buildWarning({ dir: null, files: {} });

  const dir = await createDumpDir(tool);
  const files: Record<string, string> = {};
  for (const file of dump(dir, content)) {
    const target = join(dir, file.name);
    await writeFile(target, file.content, "utf-8");
    files[file.name] = target;
  }
  return buildWarning({ dir, files });
}

/** 头部预览的结果；`omitted` 为 0 表示头部的就是全文 */
export interface HeadPreview {
  readonly head: string;
  readonly omitted: number;
}

/** 只留头部：结果按出现顺序排、尾部参考价值低的工具用这一种 */
export function headPreview(text: string, size = 1000): HeadPreview {
  if (text.length <= size) return { head: text, omitted: 0 };
  return { head: text.slice(0, size), omitted: text.length - size };
}

/** 头尾各留一段的结果；`tail` 为空串时 `head` 就是全文 */
export interface HeadTailPreview {
  readonly head: string;
  readonly tail: string;
  readonly omitted: number;
}

/** 头尾各留一段：命令输出那种「开头是报错、结尾也是报错」的东西用它 */
export function headTailPreview(text: string, size = 1000): HeadTailPreview {
  if (text.length <= size * 2) return { head: text, tail: "", omitted: 0 };
  return {
    head: text.slice(0, size),
    tail: text.slice(-size),
    omitted: text.length - size * 2,
  };
}

/** 这一次调用专属的目录：时间戳只保证人读得懂，去重靠后面那一段随机串 */
async function createDumpDir(tool: string): Promise<string> {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const rand = Math.random().toString(36).slice(2, 8);
  const dir = join(tmpdir(), "ai-zen", "tool-output", `${tool}-${stamp}-${rand}`);
  await mkdir(dir, { recursive: true });
  return dir;
}
