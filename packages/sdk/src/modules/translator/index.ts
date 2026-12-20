import { en } from "./en.js";
import { stderrLog, type Log } from "../../app/ports.js";

export type Language = "zh" | "en";

export type Translator = (text: string, params?: Record<string, string | number>) => string;

export function languageOf(tag: string, log: Log = stderrLog): Language {
  const primary = tag.trim().toLowerCase().split("-")[0] ?? "";
  if (primary === "en") return "en";
  if (primary === "" || primary === "zh") return "zh";
  warnOnce(`tag:${primary}`, `unknown language "${tag}"; the source text is used`, log);
  return "zh";
}

export function createTranslator(
  readLanguage: () => Language,
  log: Log = stderrLog,
): Translator {
  return (text, params) => {
    const template = readLanguage() === "en" ? englishOf(text, log) : text;
    return params === undefined ? template : fill(template, params);
  };
}

function languageReaderOf(settings: { readonly language: string }, log: Log): () => Language {
  return () => languageOf(settings.language, log);
}

export function configTranslator(
  settings: { readonly language: string },
  log: Log,
): Translator {
  return createTranslator(languageReaderOf(settings, log), log);
}

function englishOf(text: string, log: Log): string {
  const translated = Object.hasOwn(en, text) ? en[text] : undefined;
  if (translated !== undefined) return translated;
  warnOnce(`missing:${text}`, `no English for "${text}"; the source text is used`, log);
  return text;
}

function fill(template: string, params: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (placeholder, name: string) =>
    name in params ? String(params[name]) : placeholder,
  );
}

const reported = new Set<string>();

function warnOnce(key: string, line: string, log: Log): void {
  if (reported.has(key)) return;
  reported.add(key);
  log.warn(`[i18n] ${line}`);
}
