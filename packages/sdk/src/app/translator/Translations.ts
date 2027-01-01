import type { App } from "../App.js";
import type { SettingsWhere } from "../../plugins/settings/Settings.js";
import { zh } from "./zh.js";
import {
  createTranslator,
  LANGUAGES,
  languageOf,
  type Language,
  type Translator,
} from "./index.js";

// 旧插件按中文源串登记：内置反向表把中文源认回现在的英文源，两处都写入以便新旧调用点都能命中。
const SOURCE_BY_CHINESE = new Map(Object.entries(zh).map(([source, chinese]) => [chinese, source]));

export type TranslationTable = Partial<Record<Language, Record<string, string>>>;

export type TranslationsDeps = Pick<App, "settings" | "hasService" | "log" | "record" | "seed">;

export class Translations {
  private defaultT: Translator | undefined;

  private readonly tables: Record<Language, Map<string, string>> = {
    en: new Map(),
    zh: new Map(),
  };

  private readonly reported = new Set<string>();

  constructor(private readonly app: TranslationsDeps) {}

  get t(): Translator {
    return (this.defaultT ??= this.at({}));
  }

  at(where: SettingsWhere): Translator {
    return createTranslator(
      () => languageOf(this.configuredLanguage(where), this.app.log, this.reported),
      this.app.log,
      (language, source) => this.tables[language].get(source),
      this.reported,
    );
  }

  // App.start 在地装插件之前就要拿 App 锁、就要写日志，那会儿设置还没装：退回出厂那一档。
  private configuredLanguage(where: SettingsWhere): string {
    if (!this.app.hasService("settings")) return this.app.seed.settings.language;
    return this.app.settings.scoped(where).language;
  }

  register(table: TranslationTable): void {
    for (const language of Object.keys(table)) {
      if (!LANGUAGES.includes(language as Language)) {
        throw new Error(
          `unsupported language "${language}": the registerable languages are ${LANGUAGES.join(", ")}`,
        );
      }
    }

    const written: { language: Language; source: string; before: string | undefined }[] = [];
    for (const language of LANGUAGES) {
      const dict = table[language];
      if (dict === undefined) continue;
      const into = this.tables[language];
      for (const [source, translated] of Object.entries(dict)) {
        if (typeof translated !== "string") {
          throw new Error(`a translation must be a string: "${source}" (${language})`);
        }
        const canonical = SOURCE_BY_CHINESE.get(source);
        for (const key of canonical === undefined ? [source] : [canonical, source]) {
          written.push({ language, source: key, before: into.get(key) });
          into.set(key, translated);
        }
      }
    }

    this.app.record(() => {
      for (const one of written.reverse()) {
        const into = this.tables[one.language];
        if (one.before === undefined) into.delete(one.source);
        else into.set(one.source, one.before);
      }
    });
  }
}
