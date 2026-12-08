/**
 * 本包的版本号。
 *
 * 与 `@ai-zen/agents-core` 的 `CORE_VERSION` 同一个道理：这个包会被内联进客户端产物，那里没有
 * 本包的 `package.json` 可读，所以版本号跟着构建走、写成常量。
 *
 * 与 `package.json` 的一致性由 `@ai-zen/agents-host` 的 `versions.test.ts` 钉着。
 */
export const SDK_VERSION = "2.0.0-alpha.11";
