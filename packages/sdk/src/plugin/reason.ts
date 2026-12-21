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
  | { readonly key: "start-threw"; readonly why: string }
  | { readonly key: "requires-missing"; readonly needs: string };

export type StateProblem =
  | { readonly key: "state-unreadable"; readonly file: string; readonly why: string }
  | { readonly key: "state-not-json"; readonly file: string; readonly why: string }
  | { readonly key: "state-wrong-shape"; readonly file: string };

export function installProblemText(id: string, problem: InstallProblem, t: Translator): string {
  switch (problem.key) {
    case "manifest-not-object":
      return t("插件「{id}」未安装：清单不是 JSON 对象", { id });
    case "manifest-id-mismatch":
      return t(
        "插件「{id}」未安装：清单中的 id（{declared}）与目录名不一致。插件 id 以目录名为准，两者不一致时不会安装",
        { id, declared: problem.declared },
      );
    case "manifest-entry-missing":
      return t("插件「{id}」未安装：清单缺少 entry（入口模块相对插件目录的路径，必填）", { id });
    case "manifest-entry-absolute":
      return t(
        "插件「{id}」未安装：清单中的 entry「{entry}」是绝对路径，必须使用相对插件目录的路径",
        {
          id,
          entry: problem.entry,
        },
      );
    case "manifest-entry-outside":
      return t("插件「{id}」未安装：清单中的 entry「{entry}」指向插件目录之外", {
        id,
        entry: problem.entry,
      });
    case "manifest-requires-invalid":
      return t("插件「{id}」未安装：清单中的 requires 必须是插件 id 列表（字符串数组）", { id });
    case "manifest-missing":
      return t("插件「{id}」未安装：该目录中没有 plugin.json", { id });
    case "manifest-unreadable":
      return t("插件「{id}」未安装：无法读取「{file}」：{why}", {
        id,
        file: problem.file,
        why: problem.why,
      });
    case "manifest-not-json":
      return t("插件「{id}」未安装：「{file}」不是有效的 JSON：{why}", {
        id,
        file: problem.file,
        why: problem.why,
      });
    case "entry-unloadable":
      return t("插件「{id}」未安装：无法加载入口「{entry}」：{why}", {
        id,
        entry: problem.entry,
        why: problem.why,
      });
    case "entry-not-install":
      return t(
        "插件「{id}」未安装：「{entry}」的默认导出不是同步的 install(app) 函数，也不是包含 install 函数的对象",
        { id, entry: problem.entry },
      );
    case "id-is-factory":
      return t("插件「{id}」未安装：该 id 已是出厂插件，用户目录中的同名插件不会覆盖它", { id });
    case "install-threw":
      return t("插件「{id}」未安装：{why}", { id, why: problem.why });
    case "start-threw":
      return t("插件「{id}」未启动：{why}", { id, why: problem.why });
    case "requires-missing":
      return t(
        "插件「{id}」未安装：它依赖的插件「{needs}」未安装（当前层级没有该插件、已被禁用，或加载失败）",
        { id, needs: problem.needs },
      );
  }
}

export function stateProblemText(problem: StateProblem, t: Translator): string {
  switch (problem.key) {
    case "state-unreadable":
      return t("无法读取「{file}」：{why}", { file: problem.file, why: problem.why });
    case "state-not-json":
      return t("「{file}」不是有效的 JSON：{why}", { file: problem.file, why: problem.why });
    case "state-wrong-shape":
      return t(`「{file}」的结构不符合要求：应为 { "disabled": ["id", …] }`, {
        file: problem.file,
      });
  }
}
