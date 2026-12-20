/**
 * 本包自报的版本号，出网时放进 `User-Agent`（旧版 `reference/agents/packages/sdk/src/shared/clientInfo.ts:13-17`
 * 的 `CLIENT_NAME` / `CLIENT_VERSION` / `CLIENT_USER_AGENT` 三格）。
 *
 * 为什么是常量而不是运行期读 `package.json`：这个包会被打进宿主的单文件产物
 * （`packages/host/rolldown.config.mjs`），那里没有本包的 `package.json` 可读；按 `import.meta.url`
 * 往上找会落到宿主那一份上，报出去的于是成了宿主的版本，而且看起来一切正常。常量跟着构建走。
 * 写法与 `packages/core/src/version.ts:10` 同一个（那一份的注释里写着同一件事）。宿主那边还有一份
 * 同一个数（`packages/host/version.ts` 的 `__SDK_VERSION__`，由 `host/rolldown.config.mjs` 在构建期
 * 从本包的 `package.json` 烘进去）—— 两处对不上时，ACP 握手报的 SDK 版本与出网自称就不是同一个数。
 *
 * 这里会出什么错：改了 `package.json` 的版本而忘了这一格，出网自称停在上一个数上 ——
 * 服务方那边按它认客户端，认到的是旧的。同一份对账在 `version.test.ts`（读本包的 `package.json`），
 * 对不上就是那个用例红。
 */
export const SDK_VERSION = "2.0.0-alpha.12";

/**
 * 出网时的自称：`名字/版本`。有些服务方要求客户端用自己的名字，而不是 HTTP 库或通用 SDK 的
 * （旧版 `clientInfo.ts:8-9` 写的就是这一条），拿 `node`、`openai-node` 之类去顶等于没标识。
 */
export const CLIENT_USER_AGENT = `ai-zen-agents/${SDK_VERSION}`;
