import type { Translator } from "../modules/translator/index.js";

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

export type StateProblem =
  | { readonly key: "state-unreadable"; readonly file: string; readonly why: string }
  | { readonly key: "state-not-json"; readonly file: string; readonly why: string }
  | { readonly key: "state-wrong-shape"; readonly file: string };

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
      return t("插件「{id}」没有装：这一个 id 已经是出厂插件，用户目录里那个插件不顶替它", { id });
    case "install-threw":
      return t("插件「{id}」没有装：{why}", { id, why: problem.why });
    case "requires-missing":
      return t(
        "插件「{id}」没有装：它要的「{needs}」没有装上（这一层没有这个插件、它被停用了，或者它自己也没装上）",
        { id, needs: problem.needs },
      );
  }
}

export function stateProblemText(problem: StateProblem, t: Translator): string {
  switch (problem.key) {
    case "state-unreadable":
      return t("读不出「{file}」：{why}", { file: problem.file, why: problem.why });
    case "state-not-json":
      return t("「{file}」不是一份 JSON：{why}", { file: problem.file, why: problem.why });
    case "state-wrong-shape":
      return t(`「{file}」的形状不对：要的是 { "disabled": ["id", …] }`, { file: problem.file });
  }
}
