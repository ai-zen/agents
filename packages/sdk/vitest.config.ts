import { defineConfig } from "vitest/config";
import dotenv from "dotenv";

dotenv.config({ path: ".env.local" });

/**
 * `isolate: false`：同进程内复用模块图，省掉每个测试文件重复的 transform / import
 * （此前占掉约 6s，总耗时 14.9s → 4.3s）。
 *
 * 前提是测试不靠模块级 `vi.mock("openai")` 这类手段打穿依赖——出网动作统一走
 * `ToolEnv.deps`（`upload` / `generateImage`）注入，见 src/types/index.ts 的 ToolEnvDeps。
 * 若某个测试又引入了对共享模块的 `vi.mock`，请优先改成依赖注入，而不是退回隔离模式。
 */
export default defineConfig({
  test: {
    // 默认套件只收「不依赖仓库外夹具 / 真实 API / 本机服务」的用例：
    // e2e-*.test.ts 需要 API Key、真实网络或本机 MCP 服务，放到 `npm run test:e2e`。
    // 干净 clone 上 `npm test`（以及挂在它后面的 prepublishOnly）必须只取决于仓库内容。
    //
    // `test/e2e-relay.test.ts`（中转那两条：一轮对话 ＋ 一次断线重连）也在默认套件里：它只绑回环端口、
    // 只写临时数据根、假模型是 devDependency，不靠仓库外的任何东西；但它 spawn 的
    // `packages/relay/dist/cli.js` 与 `packages/host/dist/cli.js` 要已经 build 过 —— 根 `pnpm test` 的
    // build 链（build-relay → build-sdk → build-host）先把这三包编出来，所以在那儿能跑。
    //
    // `test/e2e-acp.test.ts`（ACP 的三条真机：一轮工具调用 ＋ 图片来回 ＋ 一次 resume 重放）同一个
    // 档：只走 stdio 与回环、数据根是临时的、假模型是那个同一个 devDependency；它 spawn 的是
    // `packages/host/dist/cli.js`（`acp` 子进程与它后面那台 `serve`），同样要那一趟 build 先做完。
    include: [
      "src/**/*.test.ts",
      "test/integration.test.ts",
      "test/e2e-relay.test.ts",
      "test/e2e-acp.test.ts",
    ],
    isolate: false,
    // 文件级并行的上限：这台机器 2 核，两个 worker 谁也不等谁，再多就互相抢
    maxWorkers: 2,
  },
});
