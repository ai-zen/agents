/**
 * 两个后台工具的名字，各只写一遍。
 *
 * 名字有两个读者，读者之间不许各抄一份字面量：这一颗插件登记候选时用它（`AsyncTaskSource`），
 * `workspace/Assembly.ts` 的 `ONE_SHOT_EXCLUDED` 摘一次性的执行体时也用它 —— 两处写着同一个字符串
 * 而改一处忘另一处，模型手上就会出现一把「结果永远投不回来」的工具，而界面上一切正常
 * （`TRD.md` §5.2 的形态那一道）。
 *
 * 单独一个文件是为了让装配只借两个名字、不借那两把工具的实现：摘除名单不需要知道
 * `commandRun` 与输出保护长什么样。
 */

/** 起一条命令就跑，结果推回发起它的会话 */
export const ASYNC_EXEC_TOOL = "async_exec";

/** 定时器：到点推一条回发起它的会话 */
export const ASYNC_TIMEOUT_TOOL = "async_timeout";
