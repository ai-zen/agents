import { defineConfig } from "vitest/config";

/**
 * `isolate: false`：与 sdk / host 同口径（同进程复用模块图）。
 *
 * 这一包的用例只碰自己：`protocol` 的 schema 与 `Online` 那张表，不起端口、不连 socket。
 * 「真起宿主 + 真中转 + 真客户端」那一条在 `packages/sdk/test/e2e-relay.test.ts`（那里才有拨号线与假模型）。
 */
export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
    isolate: false,
  },
});
