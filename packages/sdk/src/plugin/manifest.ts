/**
 * 一个插件目录里的那一份清单（`plugin.json`，`TRD.md` §6.6）。
 *
 * 两格：`entry`（必填，入口模块相对插件目录的路径）与 `requires`（可选，要先装上的那几颗 `id`）。
 * `id` 不在清单里 —— 它只认目录名，那是这一颗在盘上的身份。用户写了 `id` 且与目录名不同，这一颗
 * 不装、点名两个名字（相同视作冗余，接受）：两处都当权威的话，「停用的是哪一颗」「依赖指的是哪一颗」
 * 迟早有两个答案。
 *
 * 别的键不认也不拒（`description` / `version` 写在那里不碍事）；`disabled` 这种键也一样被忽略 ——
 * 启停状态归宿主（`plugin/state.ts`），不归插件作者。
 *
 * 这里会出什么错：允许 `entry` 指到目录外面（`../别的目录/index.mjs`）。那让「一个插件一个目录」变成
 * 一句空话，而停用 / 删除那个目录时跑的还是别处那份代码。
 */
import { isAbsolute, resolve, sep } from "node:path";

import { asRecord } from "../app/document.js";

/** 清单里那两格（`id` 不在这里：它只认目录名） */
export interface PluginManifest {
  /** 入口模块相对插件目录的路径 */
  readonly entry: string;
  /** 要先装上的那几颗 `id`（可指出厂插件，也可指别的用户插件） */
  readonly requires: readonly string[];
}

export type ManifestReading =
  | { readonly ok: true; readonly manifest: PluginManifest }
  | { readonly ok: false; readonly reason: string };

/**
 * 读一份清单：`document` 是 `plugin.json` 解析出来的那一份，`dir` 是这个插件自己的目录（`entry`
 * 要按它解析、也得留在它里面）。
 */
export function readManifest(id: string, dir: string, document: unknown): ManifestReading {
  if (typeof document !== "object" || document === null || Array.isArray(document)) {
    return fail(id, "清单不是一份 JSON 对象");
  }
  const fields = asRecord(document);

  const declaredId = fields["id"];
  if (declaredId !== undefined && declaredId !== id) {
    return fail(
      id,
      `清单里的 id（${JSON.stringify(declaredId)}）与目录名不一致：id 只认目录名，两处写不一样的就不装`,
    );
  }

  const entry = fields["entry"];
  if (typeof entry !== "string" || entry === "") {
    return fail(id, "清单里缺 entry（入口模块相对这个目录的路径，必填）");
  }
  if (isAbsolute(entry)) {
    return fail(id, `清单里的 entry「${entry}」是一个绝对路径：它得是相对这个目录的路径`);
  }
  const entryPath = resolve(dir, entry);
  if (!entryPath.startsWith(`${dir}${sep}`)) {
    return fail(id, `清单里的 entry「${entry}」指到了插件目录之外`);
  }

  const requires = requiresOf(fields["requires"]);
  if (requires === undefined) {
    return fail(id, "清单里的 requires 得是一列插件 id（字符串）");
  }

  return { ok: true, manifest: { entry, requires } };
}

/** 那两格解析完之后的入口路径：清单那一格是相对的，这一格才是 `import()` 要的那一个 */
export function entryPathOf(dir: string, manifest: PluginManifest): string {
  return resolve(dir, manifest.entry);
}

/** `requires` 缺了就是没有依赖；给了就得是一列字符串（空串与别的类型都算写错） */
function requiresOf(value: unknown): readonly string[] | undefined {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return undefined;
  if (!value.every((one) => typeof one === "string" && one !== "")) return undefined;
  return value as readonly string[];
}

/** 一句成品话：说的是哪一颗（`id`）、错在哪，`plugins.list` 的 `reason` 与日志都拿这一句 */
function fail(id: string, why: string): ManifestReading {
  return { ok: false, reason: `插件「${id}」没有装：${why}` };
}
