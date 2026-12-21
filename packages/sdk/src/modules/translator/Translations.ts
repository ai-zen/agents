import type { App } from "../../app/App.js";
import type { SettingsWhere } from "../settings/Settings.js";
import { createTranslator, languageOf, type Translator } from "./index.js";

export type TranslationsDeps = Pick<App, "settings" | "log">;

export class Translations {
  private defaultT: Translator | undefined;

  constructor(private readonly app: TranslationsDeps) {}

  get t(): Translator {
    return (this.defaultT ??= this.at({}));
  }

  at(where: SettingsWhere): Translator {
    return createTranslator(
      () => languageOf(this.app.settings.scoped(where).language, this.app.log),
      this.app.log,
    );
  }
}
