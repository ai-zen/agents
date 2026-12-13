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
 * 三个版本号都在构建时定死，注入成 `__HOST_VERSION__` / `__SDK_VERSION__` / `__CORE_VERSION__`。
 *
 * 运行期一条都读不出来：SDK 与 Core 被捆进这一份产物，`node_modules` 里没有它们，`import.meta.url`
 * 往上找也找不到它们的 `package.json`。宿主要报「我是这一版、底下的 SDK 与 Core 是哪一版」，就得
 * 在这一刻把三个数烘进去。
 * 这里会出什么错：只在源码树上跑得通、装出来的包里报 ENOENT —— 或者更糟，回落到宿主自己那一份
 * `package.json`，把 SDK 与 Core 的版本报成宿主的版本。
 */
const corePkg = JSON.parse(readFileSync(new URL("../core/package.json", import.meta.url), "utf-8"));
const sdkPkg = JSON.parse(readFileSync(new URL("../sdk/package.json", import.meta.url), "utf-8"));

const define = {
  __HOST_VERSION__: JSON.stringify(pkg.version),
  __SDK_VERSION__: JSON.stringify(sdkPkg.version),
  __CORE_VERSION__: JSON.stringify(corePkg.version),
};

export default defineConfig({
  // 一个入口：命令行（`bin` 与 `exports["."]` 都指向它）。宿主的正文在 SDK 里，这一份只剩装配根那几句
  input: { cli: "src/index.ts" },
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
