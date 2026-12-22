import type { AgentNS } from "@ai-zen/agents-core";

export const TRIGRAM_MIN_LENGTH = 3;

export const SNIPPET_LENGTH = 160;

export const SNIPPET_LEAD = 40;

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

export function keywordOf(keyword: string): string | undefined {
  const trimmed = keyword.trim();
  return trimmed === "" ? undefined : trimmed;
}

function asciiFold(text: string): string {
  return text.replace(/[A-Z]/g, (character) => character.toLowerCase());
}

export function messageTextMatches(searchText: string, keyword: string): boolean {
  const useFts = [...keyword].length >= TRIGRAM_MIN_LENGTH;

  const fold = (text: string): string => (useFts ? text.toLowerCase() : asciiFold(text));
  return fold(searchText).includes(fold(keyword));
}

export function sessionNameMatches(name: string, keyword: string): boolean {
  return asciiFold(name).includes(asciiFold(keyword));
}

export function snippetOf(searchText: string, keyword: string): string {
  const characters = [...searchText];
  const at = searchText.indexOf(keyword);
  if (at < 0) return characters.slice(0, SNIPPET_LENGTH).join("");

  const position = [...searchText.slice(0, at)].length + 1;
  const from = Math.max(1, position - SNIPPET_LEAD);
  return characters.slice(from - 1, from - 1 + SNIPPET_LENGTH).join("");
}
