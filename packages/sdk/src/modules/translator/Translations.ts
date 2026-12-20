import type { App } from "../../app/App.js";
import type { SettingsWhere } from "../settings/Settings.js";
import { configTranslator, type Translator } from "./index.js";

export type TranslationsDeps = Pick<App, "settings" | "log">;

export class Translations {

  readonly t: Translator;

  constructor(private readonly app: TranslationsDeps) {
    this.t = this.at({});
  }

  at(where: SettingsWhere): Translator {
    return configTranslator(this.app.settings.scoped(where), this.app.log);
  }
}
