/**
 * 本包的版本号。
 *
 * 写成常量而不是运行期读 `package.json`：这个包会被打进客户端与宿主的产物里（CLI 的内联、
 * 桌面的 asar），那些位置没有本包的 `package.json` 可读。常量跟着构建走，什么时候都读得到。
 *
 * 与 `package.json` 的一致性由同目录的 `version.test.ts` 钉着（读的是本包的 `package.json`）：
 * 两边对不上就是一个红了的用例，而不是出网自称悄悄停在旧数上。
 */
export const CORE_VERSION = "5.0.0-alpha.8";
