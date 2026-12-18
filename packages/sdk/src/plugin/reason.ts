/**
 * 插件那一层的失败句子：**里面存的是「哪一句 + 参数」，交出去那一刻才现渲染**（`TRD.md` §6.6）。
 *
 * 为什么不在产生处渲染：装插件发生在 `App.start()` 的那一趟里、`settings.load()` **之前**
 * （插件在 `install` 里登记设置格与行认领，第一趟读盘就得看得见它们），那一刻 `settings.language`
 * 还是出厂默认值 —— 用户设的语言根本还没读进来，在产生处渲染必然渲染出错的语种。
 * 而这句话是给界面的：**交给界面的那一刻是 `plugins.list`**，那时语言已经读好了。所以这一层存
 * 「哪一句 + 参数」，由 `app.translator.t` 在出口现读设置渲染（`Translations` 本来就只有那一句
 * 「到时候问谁」）。
 *
 * 日志那一行是另一类文本（`TRD.md` 附录 A.3 一律英文）：同一句走英文字典渲染，不为它再写一份措辞
 * —— 两份英文措辞迟早在某一颗插件上分叉，而日志与界面说的必须是同一件事。
 *
 * 这里会出什么错：在某一处写成品句子（`${id}` 也好、`+` 拼也好）交给 `PluginRow.reason`。那一句在
 * 装的那一趟就被定住了语种，用户之后把语言改成中文也还是那一句。
 */
import type { Translator } from "../modules/translator/index.js";

/**
 * 一颗插件自己坏在哪（`PluginRow.reason` 的里子）。
 *
 * `key` 是这一句的键，其余几格是那几个占位符的参数 —— 与 `en.ts` 里的键逐字对应（词典守卫那两条
 * 机械检查盯着它们：字面量改了半个字、或者加了键没人用，红在用例上）。
 */
export type InstallProblem =
  | { readonly key: "manifest-not-object" }
  | { readonly key: "manifest-id-mismatch"; readonly declared: string }
  | { readonly key: "manifest-entry-missing" }
  | { readonly key: "manifest-entry-absolute"; readonly entry: string }
  | { readonly key: "manifest-entry-outside"; readonly entry: string }
  | { readonly key: "manifest-requires-invalid" }
  | { readonly key: "manifest-missing" }
  | { readonly key: "manifest-unreadable"; readonly file: string; readonly why: string }
  | { readonly key: "manifest-not-json"; readonly file: string; readonly why: string }
  | { readonly key: "entry-unloadable"; readonly entry: string; readonly why: string }
  | { readonly key: "entry-not-install"; readonly entry: string }
  | { readonly key: "id-is-factory" }
  | { readonly key: "install-threw"; readonly why: string }
  | { readonly key: "requires-missing"; readonly needs: string };

/** 状态表（`plugins.json`）坏在哪：它说的是这份文件，不是某一颗插件 */
export type StateProblem =
  | { readonly key: "state-unreadable"; readonly file: string; readonly why: string }
  | { readonly key: "state-not-json"; readonly file: string; readonly why: string }
  | { readonly key: "state-wrong-shape"; readonly file: string };

/** 一颗插件为什么没装上（中文原文那一句；`id` 由调用方给 —— 它在那一行上） */
export function installProblemText(id: string, problem: InstallProblem, t: Translator): string {
  switch (problem.key) {
    case "manifest-not-object":
      return t("插件「{id}」没有装：清单不是一份 JSON 对象", { id });
    case "manifest-id-mismatch":
      return t(
        "插件「{id}」没有装：清单里的 id（{declared}）与目录名不一致：id 只认目录名，两处写不一样的就不装",
        { id, declared: problem.declared },
      );
    case "manifest-entry-missing":
      return t("插件「{id}」没有装：清单里缺 entry（入口模块相对这个目录的路径，必填）", { id });
    case "manifest-entry-absolute":
      return t(
        "插件「{id}」没有装：清单里的 entry「{entry}」是一个绝对路径：它得是相对这个目录的路径",
        {
          id,
          entry: problem.entry,
        },
      );
    case "manifest-entry-outside":
      return t("插件「{id}」没有装：清单里的 entry「{entry}」指到了插件目录之外", {
        id,
        entry: problem.entry,
      });
    case "manifest-requires-invalid":
      return t("插件「{id}」没有装：清单里的 requires 得是一列插件 id（字符串）", { id });
    case "manifest-missing":
      return t("插件「{id}」没有装：这个目录里没有 plugin.json", { id });
    case "manifest-unreadable":
      return t("插件「{id}」没有装：读不出「{file}」：{why}", {
        id,
        file: problem.file,
        why: problem.why,
      });
    case "manifest-not-json":
      return t("插件「{id}」没有装：「{file}」不是一份 JSON：{why}", {
        id,
        file: problem.file,
        why: problem.why,
      });
    case "entry-unloadable":
      return t("插件「{id}」没有装：入口「{entry}」加载不了：{why}", {
        id,
        entry: problem.entry,
        why: problem.why,
      });
    case "entry-not-install":
      return t(
        "插件「{id}」没有装：「{entry}」的默认导出不是同步的 install(app) 函数（也不是带 install 函数的对象）",
        { id, entry: problem.entry },
      );
    case "id-is-factory":
      return t("插件「{id}」没有装：这一个 id 已经是出厂插件，用户目录里那一颗不顶替它", { id });
    case "install-threw":
      return t("插件「{id}」没有装：{why}", { id, why: problem.why });
    case "requires-missing":
      return t(
        "插件「{id}」没有装：它要的「{needs}」没有装上（这一层没有这一颗、它被停用了，或者它自己也没装上）",
        { id, needs: problem.needs },
      );
  }
}

/** 状态表那一份为什么不能用（`plugins.list` 的 `stateError` 与 `setEnabled` 的拒写句） */
export function stateProblemText(problem: StateProblem, t: Translator): string {
  switch (problem.key) {
    case "state-unreadable":
      return t("读不出「{file}」：{why}", { file: problem.file, why: problem.why });
    case "state-not-json":
      return t("「{file}」不是一份 JSON：{why}", { file: problem.file, why: problem.why });
    case "state-wrong-shape":
      // 反引号：这一句里带一对引号，写成字符串 prettier 会挑单引号，而词典守卫只认双引号与反引号
      // 那两种字面量（它扫的是「一句包了 t() 的中文」）
      return t(`「{file}」的形状不对：要的是 { "disabled": ["id", …] }`, { file: problem.file });
  }
}
