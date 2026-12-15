/**
 * 数据文件上那一格 `version`：**数据布局的代数**，不是产品版本。
 *
 * 为什么存在：路径隔离（`host/paths.ts` 的 `<数据根>/v2/`）只挡住「各自用各自的目录」。有三种情形它
 * 挡不住 —— 有人把两代指到同一个目录上、一份文件被拷来拷去、项目级那几份本来就在两代之间共享 ——
 * 那时候「这一份是谁写的」只能由文件自己说。
 *
 * **这一格是「数据的代」，等于 `@ai-zen/agents-sdk` 的主版本**（仓主 2026-12-15 定）：今天 sdk 是
 * `2.0.0-alpha.11`，所以这一格是 `2`；sdk 到 `3.x` 这一格就走 `3`。同一套说法覆盖 `ai-zen.db` /
 * `v2/run/host.json` / `v2/run/token` / `v2/run/next-version.json` 与目录 `<数据根>/v2/` 里那个 `v2`：
 * 它们说的都是「这一代」= sdk 的主版本。它**不是产品版本**（宿主是 `0.2.0-alpha.12`，客户端另算），
 * 也不跟着产品版本走：产品发到 `0.9` 只要数据布局没变，这一格就还是 `2`。
 *
 * 别与 `v2/run/host.json` 里那一格 `version` 混了：那个是**宿主的构建版本**（`0.2.0-alpha.12` 这种），
 * 报「这一台跑的是哪一版」，两格名字撞了但说的是两件事 —— 别把它改了。
 *
 * 两档读法，判据一句话：**缺省 = 手写的 → 宽容；写明了不是这一代 → 拒。**
 *
 * - {@link ownGenerationProblem}：数据根里那几份（`config.json`、`agents/*.json`、`sub-agents/*.json`）。
 *   它们**只由这一代自己写**，所以缺了那一格同样是别人放进来的 —— 拒读，而且不许走「读不懂就恢复
 *   出厂」那条路（那一条会把「不是这一代」悄悄变成「用户配置没了」）。
 * - {@link sharedGenerationProblem}：项目级那几份（`<项目>/.agents/sub-agents/*.json` 这种跨版本共享、
 *   人写为主的）。缺那一格按这一代读 —— 手写是常态；写明了别的代数就不猜。
 *
 * 不带这一格的两种文件（由各自的生态定形状，不是我们的格式）：`mcp.json` 五层链、`skills/` 那一套
 * `SKILL.md`。往里面塞我们自己的字段会让别人的工具对不上，这一份模块因此只管自己那几份，
 * 一个字都不碰它们。
 *
 * 从不做什么：不迁移旧值、不「读不懂就当没有」、不把两档合成一档（数据根那一档的严格性正是它的用处）。
 */

/** 这一代的数据布局代数：写进每一份内部 JSON 的 `version` 那一格 */
export const DATA_GENERATION = 2;

/**
 * 那一格的名字。就这一个词 —— 不造 `schemaVersion` / `formatVersion` 之类的第二套说法：同一件事有两个
 * 名字，读的人就得记住哪一种文件用哪一个。
 */
export const GENERATION_FIELD = "version";

/**
 * 写：给一份要落盘的文档盖上这一代的印记。
 *
 * 交回**新的一份**（不改入参：入参可能是调用方手里那一份底稿），并且把 `version` 排在第一位 ——
 * 人打开文件第一眼就该看见它是哪一代写的。文档里已经带着的 `version` 一律换成本代的：写进这一代
 * 目录的文件，说的只能是这一代。
 */
export function stamped(document: object): Record<string, unknown> {
  const { [GENERATION_FIELD]: _foreign, ...rest } = document as Record<string, unknown>;
  return { [GENERATION_FIELD]: DATA_GENERATION, ...rest };
}

/**
 * 读数据根里那一份（这一代自己写的）：这一代的 → `null`，否则 → 一句能看懂的话。
 *
 * 交回句子而不是抛，是因为三个读者报错的样子不一样（启动播种照实失败、定义表记一句跳过、配置域
 * 折成一个 `HostError`），而判据只有一条 —— 这三个地方各写一遍「缺了算不算」，迟早有一处松一格。
 *
 * 句子说三件事：这是哪一份文件、为什么说它不是这一代的、以及人能做什么（挪走它）。
 */
export function ownGenerationProblem(document: Record<string, unknown>, where: string): string | null {
  const value = document[GENERATION_FIELD];
  if (value === DATA_GENERATION) return null;
  const why =
    value === undefined
      ? `里没有 "${GENERATION_FIELD}": ${DATA_GENERATION} 这一格`
      : `写的是 "${GENERATION_FIELD}": ${shown(value)}`;
  return (
    `「${where}」不是这一代的：这一代写下的每一份都是 "${GENERATION_FIELD}": ${DATA_GENERATION}，` +
    `而这一份${why}。它只可能是上一代留下的、或者从别处拷进来的 —— 这一代不读它，也不替你换一份：` +
    `把它挪走（或者把那一格改回 ${DATA_GENERATION}），下一次启动会重新播种一份。`
  );
}

/**
 * 读项目级那一份（跨版本共享、人写为主）：缺那一格算这一代，写明了别的代数就是别的代数。
 *
 * 「缺了算这一代」不是宽容，是手写那一份本来就不带它（`{ "id": …, "messages": … }` 就是一份合法的
 * 定义）。但人写明了一格 `"version": 1`，那就是他自己说「这是另一代的」—— 这一档不猜。
 */
export function sharedGenerationProblem(
  document: Record<string, unknown>,
  where: string,
): string | null {
  const value = document[GENERATION_FIELD];
  if (value === undefined || value === DATA_GENERATION) return null;
  return (
    `「${where}」是另一代写的：它的 "${GENERATION_FIELD}" 是 ${shown(value)}，这一代是 ${DATA_GENERATION}。` +
    `手写的文件没有那一格时按这一代读，但写明了别的代数就不猜 —— 把它挪走，或者把那一格改成 ` +
    `${DATA_GENERATION} 再来。`
  );
}

/** 那一格在句子里怎么显示：字符串带上引号、别的按 JSON 原样（`1` 就是 `1`，`"2"` 看得出是字符串） */
function shown(value: unknown): string {
  return JSON.stringify(value) ?? String(value);
}
