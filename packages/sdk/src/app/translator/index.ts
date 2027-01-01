import { en as legacyEn } from "./en.js";
import { zh } from "./zh.js";
import { stderrLog, type Log } from "../ports.js";

export type Language = "zh" | "en";

export const LANGUAGES: readonly Language[] = ["en", "zh"];

export type Translator = (text: string, params?: Record<string, string | number>) => string;

// 没有 translator 可用的地方（纯函数、测试、还没装设置的单例）：源串照旧，参数照填。
export const passThrough: Translator = (text, params) =>
  params === undefined ? text : fill(text, params);

export type TranslationReader = (language: Language, source: string) => string | undefined;

export function translatedLog(log: Log, t: Translator): Log {
  return {
    info: (line) => log.info(t(line)),
    warn: (line) => log.warn(t(line)),
    error: (line) => log.error(t(line)),
  };
}

export function languageOf(
  tag: string,
  log: Log = stderrLog,
  reported: Set<string> = standaloneReported,
): Language {
  const primary = tag.trim().toLowerCase().split("-")[0] ?? "";
  if (primary === "en" || primary === "zh") return primary;
  if (primary !== "") {
    warnOnce(`tag:${primary}`, `unknown language "${tag}"; falling back to en`, log, reported);
  }
  return "en";
}

export function createTranslator(
  readLanguage: () => Language,
  log: Log = stderrLog,
  read: TranslationReader = () => undefined,
  reported: Set<string> = standaloneReported,
): Translator {
  return (text, params) => {
    const template = textOf(readLanguage(), text, log, read, reported);
    return params === undefined ? template : fill(template, params);
  };
}

// 不装 App 的调用方（客户端、命令行）只用得上 SDK 自带的英文源与中文表。
export function translatorFor(language: Language, log: Log = stderrLog): Translator {
  return createTranslator(() => language, log);
}

function textOf(
  language: Language,
  text: string,
  log: Log,
  read: TranslationReader,
  reported: Set<string>,
): string {
  const registered = read(language, text);
  if (registered !== undefined) return registered;
  if (language === "zh") {
    const translated = zhOf(text);
    if (translated !== undefined) return translated;
    if (legacyEnglishOf(text) !== undefined || hasCjk(text)) return text;
    warnOnce(
      `missing-zh:${text}`,
      `no Chinese for "${text}"; the source text is used`,
      log,
      reported,
    );
    return text;
  }
  const legacy = legacyEnglishOf(text);
  if (legacy !== undefined) return legacy;
  if (hasCjk(text)) {
    warnOnce(
      `missing-en:${text}`,
      `no English for "${text}"; the source text is used`,
      log,
      reported,
    );
  }
  return text;
}

function zhOf(source: string): string | undefined {
  return Object.hasOwn(zh, source) ? zh[source] : undefined;
}

function legacyEnglishOf(source: string): string | undefined {
  return Object.hasOwn(legacyEn, source) ? legacyEn[source] : undefined;
}

function hasCjk(text: string): boolean {
  return /[\u3400-\u9fff]/.test(text);
}

function fill(template: string, params: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (placeholder, name: string) =>
    name in params ? String(params[name]) : placeholder,
  );
}

// 不挂 App 的调用方（客户端、命令行）共用一个进程级去重集合；挂 App 时由 Translations 自带。
const standaloneReported = new Set<string>();

function warnOnce(key: string, line: string, log: Log, reported: Set<string>): void {
  if (reported.has(key)) return;
  reported.add(key);
  log.warn(`[i18n] ${line}`);
}
