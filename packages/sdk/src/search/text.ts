/**
 * 搜索那一条线上「正文」是怎么算出来的：喂给索引的纯文本、关键词的匹配口径、命中的那一小段。
 *
 * 三件事都只在这里写一次：sqlite 那一份把 {@link searchTextOf} 写进 `messages.searchText`、把后两条
 * 同样的口径写进 SQL（片段仍在 SQL 里截，见 `store/SqliteStore.ts` 的 `SNIPPET`），内存那一份在线性
 * 实现里逐条调这里的函数。判据分两处写就会分成两套答案 —— 同一条用例在两种存储上给出不同结果时，
 * 谁都不会报错。
 */
import type { AgentNS } from "@ai-zen/agents-core";

/**
 * trigram 分词器能匹配的最小查询长度（按字符算，不是字节）：两字中文这类更短的词组在 trigram 下
 * 必然搜不到，一律退回子串（`LIKE`）匹配。
 */
export const TRIGRAM_MIN_LENGTH = 3;

/** 片段长度（按字符算）：命中位置之前带一点上下文，够人看出这一条说的是什么 */
export const SNIPPET_LENGTH = 160;

/** 命中位置之前保留的字数 */
export const SNIPPET_LEAD = 40;

/**
 * 喂给全文索引的纯文本：只取 `content` 里的文本段，拼起来、空白归一。
 *
 * 图片段与文件段没有可搜的字；整条 `payload` 序列化进来则会把 JSON 键名一起索引，于是搜 `id`
 * 会命中所有工具调用。`content` 是裸字符串时它自己就是那一段文本。
 *
 * 段与段之间拼一个空格：拆成两段的两句话因此仍是两段，`配色` 搜得到，而跨段拼出来的词搜不到 ——
 * 这与内存那一份逐字一致（两边都用这一个函数，不各自拼一遍）。
 */
export function searchTextOf(message: AgentNS.Message): string {
  const content = message.content;
  const parts =
    content === undefined
      ? []
      : typeof content === "string"
        ? [content]
        : content.filter((section) => section.type === "text").map((section) => section.text);

  return parts.join(" ").replace(/\s+/g, " ").trim();
}

/**
 * 关键词去掉首尾空白；空的一个字都不查。
 *
 * `LIKE '%%'` 会把全库带回来，而空串进 FTS 是一条语法错误 —— 两种都不是「什么都没搜」该有的结果。
 */
export function keywordOf(keyword: string): string | undefined {
  const trimmed = keyword.trim();
  return trimmed === "" ? undefined : trimmed;
}

/**
 * SQLite 的 `LIKE` 只把 ASCII 的大小写当一回事，非 ASCII 逐字比。内存那一份要给出同一批结果，
 * 折叠就得按同一个口径来。
 */
function asciiFold(text: string): string {
  return text.replace(/[A-Z]/g, (character) => character.toLowerCase());
}

/** trigram 分词器按 Unicode 简单大小写折叠（`case_sensitive` 缺省是 0，即不区分大小写） */
function unicodeFold(text: string): string {
  return text.toLowerCase();
}

/**
 * 消息正文里有没有这个词。两条分支与 sqlite 那一份一一对应：三字及以上走 FTS（Unicode 折叠），
 * 更短走 `LIKE`（只折 ASCII）。折叠口径不同是那两条路各自的事实，不是这里多此一举。
 */
export function messageTextMatches(searchText: string, keyword: string): boolean {
  const useFts = [...keyword].length >= TRIGRAM_MIN_LENGTH;
  const fold = useFts ? unicodeFold : asciiFold;
  return fold(searchText).includes(fold(keyword));
}

/** 会话名里有没有这个词：名字只走 `LIKE`（它不进任何索引），所以永远按 LIKE 的口径折 */
export function sessionNameMatches(name: string, keyword: string): boolean {
  return asciiFold(name).includes(asciiFold(keyword));
}

/**
 * 命中的那一小段：命中位置之前留 {@link SNIPPET_LEAD} 个字，一共 {@link SNIPPET_LENGTH} 个字；
 * 正文里找不到（只在大写上对得上）就从头截一段。
 *
 * 位置按字符（码点）算，与 SQLite 的 `instr` / `substr` 对 TEXT 的算法一致 —— 按码元算的话，
 * 正文里有一个 emoji，后面每一个位置都会偏一格。找位置那一步与 `instr` 同样是区分大小写的。
 */
export function snippetOf(searchText: string, keyword: string): string {
  const characters = [...searchText];
  const at = searchText.indexOf(keyword);
  if (at < 0) return characters.slice(0, SNIPPET_LENGTH).join("");

  // 命中落在第几个字符（从 1 起算，与 `instr` 同一个口径）
  const position = [...searchText.slice(0, at)].length + 1;
  const from = Math.max(1, position - SNIPPET_LEAD);
  return characters.slice(from - 1, from - 1 + SNIPPET_LENGTH).join("");
}
