import { readFileSync } from "node:fs";

import { defineConfig } from "rolldown";

/**
 * 宿主的打包配置。
 *
 * ## 为什么从 `tsc` 改成打包
 *
 * 首次拉起宿主是 `npx -y @ai-zen/agents-host@<range> serve`：npx 先把这个包**连同它的运行期依赖**
 * 下下来。按 `tsc` 的产物实测，那棵树是 126 MB 的 tarball、91 MB 的 `node_modules` —— 其中
 * `openai` 35 MB、`@typescript/typescript-linux-x64` 27 MB（`@trpc/server` 的非 optional peer，
 * npm 会自动装，而宿主运行期根本不跑 tsc）。冷缓存第一次要十几秒，慢网几分钟。整包打成一个文件
 * 之后是 1 MB 量级：拉的就是这一个 tarball，没有依赖要解析、没有 peer 要补。
 *
 * ## 依赖因此移进 `devDependencies`
 *
 * 运行期不再需要 `node_modules`：`openai` / `zod` / `@trpc/server` / `ws` 与 `@ai-zen/*` 都在产物
 * 里。留在 `dependencies` 只会让 npm 再下一遍那 126 MB。
 *
 * ## 声明文件仍由 `tsc` 出
 *
 * 本包对外还是一个库（`exports["."]` 指向 `dist/index.js`，类型在 `dist/index.d.ts`）。打包器不
 * 生成声明，所以 `build` 是两段：`tsc -p tsconfig.build.json`（只出 `.d.ts`）随后
 * `rolldown -c rolldown.config.mjs`（出 JS）。
 */
const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf-8"));

/**
 * 版本号在构建时定死，注入成 `__HOST_VERSION__`。
 *
 * 打包之后 `src/infra/version.ts` 里「`import.meta.url` 往上两级读 `package.json`」那条路不再
 * 成立（产物不在 `dist/<模块>/` 那种形状里），而版本是宿主自报事实的一部分（`host.version` 那
 * 一格），不能缺。
 */
const define = { __HOST_VERSION__: JSON.stringify(pkg.version) };

export default defineConfig({
  // 两个入口：命令行（`bin` 指向它）与库（`exports["."]`）
  input: { cli: "src/cli.ts", index: "src/index.ts" },
  platform: "node",
  transform: { define },
  output: {
    dir: "dist",
    format: "esm",
    entryFileNames: "[name].js",
    chunkFileNames: "chunks/[name]-[hash].js",
    sourcemap: true,
  },
});
