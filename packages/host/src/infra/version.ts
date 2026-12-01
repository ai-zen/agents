import { readFileSync } from "node:fs";

/**
 * 本包的版本号。
 *
 * 构建时由 `rolldown.config.mjs` 注入成字面量（`__HOST_VERSION__`）：产物是**一个打包后的文件**，
 * 目录形状不再跟着源码走，`import.meta.url` 往上两级也就不再是包根 —— 读 `package.json` 那条路
 * 在产物里不成立。
 *
 * `typeof` 判断留了一条回退：直接跑 TS（`vitest`、调试）时没有构建期注入，标识符是未声明的全局
 * —— `typeof` 对未声明标识符安全返回 `"undefined"`，不会抛 `ReferenceError`。
 */
declare const __HOST_VERSION__: string | undefined;

/**
 * 直接跑 TS 时用：源码在 `src/infra/`，往上两级是包根。
 *
 * 读不到就抛：这个文件是包的一部分，缺了说明安装本身是坏的，而这条路径上唯一有意义的结果是
 * 启动失败并留下原因，不是拿一个假版本继续跑。
 */
function readVersionFromPackage(): string {
  const url = new URL("../../package.json", import.meta.url);
  try {
    const parsed: unknown = JSON.parse(readFileSync(url, "utf8"));
    const version = (parsed as { version?: unknown }).version;
    if (typeof version !== "string" || version.trim() === "") {
      throw new Error("version is missing");
    }
    return version.trim();
  } catch (cause) {
    throw new Error(`Cannot read the host version from "${url.pathname}"`, { cause });
  }
}

export function resolveHostVersion(): string {
  if (typeof __HOST_VERSION__ === "string" && __HOST_VERSION__.trim() !== "") {
    return __HOST_VERSION__.trim();
  }
  return readVersionFromPackage();
}
