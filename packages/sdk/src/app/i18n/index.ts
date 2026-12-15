/**
 * 文案域：给用户看的那一句话按当前语言渲染，渲染发生在产生这句话的那一处。
 *
 * 旧版同一件事在 `reference/agents/packages/host/src/modules/i18n/index.ts`（26 行）：造一个翻译函数，
 * 语言在调用那一刻现读；键就是中文原文，`en` 那一档查字典、缺译回落原文，参数用 `{name}` 占位。
 * 那四条口径照抄，只多两处日志：本仓的 `t()` 调用点分散在六个域里，一句静默的回落没有人会注意到。
 *
 * 这里会出什么错：把语言存成快照（造翻译函数时读一次）。那之后用户在配置里改 `language`，
 * 界面上一个字的文案都不变，而且要重启宿主才看得出来 —— 旧版把这一条写在那 26 行的注释里，
 * 正是因为「多一份要同步的快照」是这一域唯一会犯的错。
 */
import { en } from "./en.js";
import { stderrLog, type Log } from "../ports.js";

/** 认得的两种语言：`zh` 是原文那一档，`en` 是唯一有字典的那一档 */
export type Language = "zh" | "en";

/** 一句话的翻译口：给原文（与占位符参数），交回此刻该显示的那一句 */
export type Translator = (text: string, params?: Record<string, string | number>) => string;

/**
 * 配置里那一格标签折成认得的两档。
 *
 * 只认主标签：`en` / `en-US` / `EN` 都算 `en`，`zh` / `zh-CN` 都算 `zh`（写法大小写与地区后缀由客户端
 * 决定，宿主不要求它们统一）。空串与没配是原文那一档 —— 没配不是写错，是按出厂那一档跑。
 *
 * 其余写法（`fr`）也落回原文，并记一行：我们没有法文字典，而「英文界面」只对想要英文的人才成立；
 * 原文永远是那份写得出的事实。这一档只记一次（同一个标签），用户改错这一格时界面上没有第二处痕迹。
 */
export function languageOf(tag: string, log: Log = stderrLog): Language {
  const primary = tag.trim().toLowerCase().split("-")[0] ?? "";
  if (primary === "en") return "en";
  if (primary === "" || primary === "zh") return "zh";
  warnOnce(`tag:${primary}`, `unknown language "${tag}"; the source text is used`, log);
  return "zh";
}

/**
 * 造一个翻译函数。语言在调用那一刻从 `readLanguage` 现读，所以配置改了不需要刷新任何东西
 * —— 把语言存成字段，就多一份要同步的快照。
 *
 * 用在产生文案的地方：把字符串字面量包一次。不要在出口遍历对象替换文本 —— 那会变成一层谁也
 * 说不清行为的递归（旧版同一句）。
 */
export function createTranslator(
  readLanguage: () => Language,
  log: Log = stderrLog,
): Translator {
  return (text, params) => {
    const template = readLanguage() === "en" ? englishOf(text, log) : text;
    return params === undefined ? template : fill(template, params);
  };
}

/**
 * 「语言每次现读」的那一个读法：`configTranslator`（默认实现）与根上那一格
 * （`app.translator`，`i18n/Translations.ts`）都从这里取同一句「到时候问谁」。
 *
 * 单拎出来是因为它必须只有一处：两处各抄一遍 `() => languageOf(settings.language, log)` 的那一天，
 * 一处被改成读快照、另一处没动，这台宿主上就有两种翻译口，而它们的分歧只会在用户改完语言之后
 * 才看得见。
 */
export function languageReaderOf(settings: { readonly language: string }, log: Log): () => Language {
  return () => languageOf(settings.language, log);
}

/**
 * 现读着造一个翻译函数 —— i18n 这一份的**默认实现**（`TRD.md` §12 那一档：给装配方与
 * 不接根的地方用；本仓根上的那一格是 `app.translator`，两者走同一句 {@link languageReaderOf}）。
 *
 * 收的是一个「交得出 `language` 这一格」的对象（根的 `app.settings` 交得出来），不是 `Settings` 本身：
 * 这一域不知道设置是怎么读出来的，也就不跟着那一域一起动。留成这一格之后，`settings.set` 写完的
 * 下一句话就走新语言 —— 调用点在每一次渲染时都重新问这一格。
 */
export function configTranslator(
  settings: { readonly language: string },
  log: Log,
): Translator {
  return createTranslator(languageReaderOf(settings, log), log);
}

/**
 * 英文那一档，缺译回落原文并记一行。
 *
 * `Object.hasOwn` 那一层不是礼貌：`en` 是普通对象字面量，原型上有 `toString`、`constructor`
 * 这些格，`en["toString"]` 会交回一个函数，接下来 `fill` 拿它去 `.replace` 就是一次崩溃
 * （旧版是 `en[text] ?? text`，同样的洞只是还没有一句原文长成那样子）。
 */
function englishOf(text: string, log: Log): string {
  const translated = Object.hasOwn(en, text) ? en[text] : undefined;
  if (translated !== undefined) return translated;
  warnOnce(`missing:${text}`, `no English for "${text}"; the source text is used`, log);
  return text;
}

/**
 * 填占位符。
 *
 * 缺参数时留下占位符原样：写成「undefined」会把「产生处少传了一个参数」伪装成一句读得通的话
 * （旧版同一个做法，`index.ts:23-27`）。
 */
function fill(template: string, params: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (placeholder, name: string) =>
    name in params ? String(params[name]) : placeholder,
  );
}

/** 已经记过的那几条：缺译与不认得的标签都只在第一次出现时说一行，否则一句文案能把 stderr 刷满 */
const reported = new Set<string>();

/** 一行，不铺栈；`[i18n]` 前缀让它与 `[mcp]` 那些日志分开 */
function warnOnce(key: string, line: string, log: Log): void {
  if (reported.has(key)) return;
  reported.add(key);
  log.warn(`[i18n] ${line}`);
}
