/**
 * 文案域（`TRD.md` §3.1 的域表最后那一格）：`app.translator.t(中文, params?)`。
 *
 * 它就是「每次现读设置、按 `settings.language` 翻」的那一份 —— 语言在**每一次调用**时从
 * `settings.language` 现读（{@link languageReaderOf} 的闭包里问的是那一格），所以 `settings.set`
 * 写完之后落库的下一条就是新语言，不必重启宿主。
 *
 * **两层**（`TRD.md` §18.3）：`language` 那一格项目那一份盖得住数据根那一份，所以翻译也跟着「这一次
 * 的处境」读 —— `t` 是没有项目语境的那一份（全局界面句子、插件表），{@link at} 交回手里有项目 /
 * 目录的那几处用的那一份（一段会话撞线那一句拒因、那一段名下的通知、一次性执行体那一句）。
 *
 * 这一域只有一个方法，为什么还要一个类而不是直接把函数挂在根上：根上的域是**对象**（`§4.2`：
 * 域对象是裸名、有方法），而 `t` 这个短名字在产生文案的那几处读起来就是这个意思
 * （`app.translator.t("……")`）。挂一个裸函数当域，`app.translator(...)` 与「根上是对象」那条约定
 * 对不上，往后这一域多一条（比如「这一台装了哪几档语言」）也没有地方放。
 *
 * 名字为什么不叫 `Translator`：那个名字是**函数**的类型（`Translator = (text, params) => string`，
 * `i18n/index.ts` 里那一份，sdk 包根导出、几处纯函数的入参用它）。同一个包根上放出两个同名符号，
 * 编译期就红；而类型那一份不许改名（几处签名与包根导出都按它写）。
 *
 * 这里会出什么错：在构造器里把 `settings.language` 的**值**读出来存成字段，或者把 `t` 换成
 * `createTranslator(() => this.language)` 那种快照 —— 改完语言，界面上一个字都不变，要到重启才看出来。
 * 这一份里没有值：`t` 只有一句「到时候问谁」。
 */
import type { App } from "../../app/App.js";
import type { SettingsWhere } from "../settings/Settings.js";
import { configTranslator, type Translator } from "./index.js";

/** 这一格要的那两格：设置（问 `language`）与日志（缺译、不认得的标签各记一行） */
export type TranslationsDeps = Pick<App, "settings" | "log">;

export class Translations {
  /** 唯一的入口：中文原文 + 占位符参数进，此刻该显示的那一句出 */
  readonly t: Translator;

  constructor(private readonly app: TranslationsDeps) {
    this.t = this.at({});
  }

  /**
   * 这一处的翻译口：**有项目的读项目那一份 `language`、没有的读数据根那一份**（`TRD.md` §18.3
   * 「读的那一侧按这一次的处境」）。{@link t} 就是没有项目语境的那一处（`where` 两格都没给）。
   *
   * 两处走同一个函数（`configTranslator`）：所以这里仍然没有语言的值，只有一句「到时候问谁」。
   *
   * 这里会出什么错：把 `where` 的结果在造的时候算完（例如据它比出一个 `Language` 存下来）—— 项目
   * 那一份的语言改完之后，那一段会话还要重启才换语言，而那正是这一域唯一会犯的错。
   */
  at(where: SettingsWhere): Translator {
    return configTranslator(this.app.settings.scoped(where), this.app.log);
  }
}
