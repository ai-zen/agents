/**
 * 「调用方式用错」：参数认不出、端口不是数字、多余的位置参数、`--relay*` 那几格自相矛盾。
 *
 * 为什么要一个单独的类型：`runHostCli` 按它分岔退出码 —— 用法错回 2 并打用法，运行期失败回 1 并把栈
 * 打出来。混成一个码，脚本就只能靠句子猜是哪一种（ACCEPTANCE 9.10）。
 *
 * 它住在宿主包里而不是 SDK：会抛它的两处（`cli.ts` 的旗标解析与 `relay/dial.ts` 的 `--relay*` 归一）都在
 * 这一侧，而 SDK 里没有一处说得出「这是一次用法错」。
 */
export class UsageError extends Error {}
