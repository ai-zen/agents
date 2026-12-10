/**
 * 本包的版本号：`agents-host version` 与发现文件里那一格报的是同一个数。
 *
 * 读的是产物旁边那一份 `package.json`（产物在 `dist/`、源在 `src/`，两者都是上一级）。
 * 这里会出什么错：这一份被捆进 `dist/chunks/` 与别的入口共用时，`../package.json` 就指到了
 * `dist/` 里不存在的那一份，起来那一刻直接 ENOENT —— 所以它只由 cli 那一个入口引用。
 */
import { readFileSync } from "node:fs";

export function hostVersion(): string {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
    version: string;
  };
  return pkg.version;
}
