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
