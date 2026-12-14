/**
 * `edit` 与 `batch_edit` 共用的替换规则：一处实现，两把工具的口径因此不会漂。
 *
 * 替换一律走回调式 replacer：字符串形式的替换值里 `$&`、`` $` ``、`$'`、`$$` 会被
 * `String.replace` 当成替换模式展开，写进去的就不再是模型给的那段字面量；回调的返回值
 * 一律按字面量处理。
 */

/** `text` 在 `content` 里非重叠出现了几次（空串算 0 次：它匹配每一个位置） */
export function countOccurrences(content: string, text: string): number {
  if (text === "") return 0;
  let count = 0;
  let at = 0;
  for (;;) {
    at = content.indexOf(text, at);
    if (at === -1) break;
    count += 1;
    at += text.length;
  }
  return count;
}

/** 换一次（或全部），交回新内容与实际换掉的次数；`oldText` 为空时什么都不换 */
export function replaceText(
  content: string,
  oldText: string,
  newText: string,
  isReplaceAll: boolean,
): { content: string; replacedCount: number } {
  const matches = countOccurrences(content, oldText);
  if (matches === 0) return { content, replacedCount: 0 };

  return {
    content: isReplaceAll
      ? content.replaceAll(oldText, () => newText)
      : content.replace(oldText, () => newText),
    replacedCount: isReplaceAll ? matches : 1,
  };
}
