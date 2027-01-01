function countOccurrences(content: string, text: string): number {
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
  old_text: string,
  new_text: string,
  is_replace_all: boolean,
): { content: string; replacedCount: number; matchCount: number } {
  const matches = countOccurrences(content, old_text);
  if (matches === 0) return { content, replacedCount: 0, matchCount: 0 };

  return {
    content: is_replace_all
      ? content.replaceAll(old_text, () => new_text)
      : content.replace(old_text, () => new_text),
    replacedCount: is_replace_all ? matches : 1,
    matchCount: matches,
  };
}

export const REPLACEMENT_PROPERTIES = {
  old_text: { type: "string", description: "Text to replace" },
  new_text: { type: "string", description: "Replacement text" },
  is_replace_all: {
    type: ["boolean", "null"],
    description:
      "Whether to replace all matches (null means false: only the first match is replaced). Make sure the old_text you provide is precise enough to avoid unintended replacements",
    default: false,
  },
} as const;
