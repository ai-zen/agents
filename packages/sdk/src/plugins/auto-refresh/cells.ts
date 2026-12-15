/**
 * 自动刷新这一颗在**配置**那一份人可编辑文件（`config.json`）上认领的那一格：刷新的时机那个顶层键归
 * 这一颗（`app/Rows.ts` 的 `claim("config", …)`），`TRD.md` §4.3 末句「模块注册认领哪些键」在配置这一份
 * 上的第一个实例。
 *
 * 与定义上那两颗（`handoff/cells.ts`、`guard/cells.ts`）的差别只有一处：配置没有行，文件里那一格**就是**
 * 过线的形状（`config.get` 交回整份文档、`tierReader` 读的也是它），所以这里没有 `ext` 那一袋、也没有
 * 抬顶格那一步，认领给的是「这一格在文件里叫什么」+ 写盘前那一判。`fold` 那一格是 `RowCells` 共享的，
 * 而 `session/Sessions.ts` 无条件读它 —— 交一个空折。
 *
 * 两件事各归一处：
 *
 * - **写盘前那一判**（`checkFile`）在这里：装了这一颗，`Config.patch()` 就要求这一格写得对（`Config.ts`
 *   的 `patch` 逐格问过来）；不装这一颗，谁也不会替这一颗要求它，更不会拒（§4.2 末句）。
 * - **读**的那一侧不在这里：`index.ts` 的 `tierReader` 现读盘上那一格、按 {@link FACTORY_TIER} 回落。
 *   两处判的是同一个集合（{@link AUTO_REFRESH_TIERS}），所以那一份取值表只有一个。
 */
import type { RowCells } from "../../app/Rows.js";
import { HostError } from "../../link/hostError.js";

/**
 * 配置里那一格的名字：一份 `config.json` 的顶层键，也是 `config.json` 与 `config.get` 里那一格的名字
 * （旧版 `autoRefreshTools?: "inner-loop-start" | "outer-loop-start" | "off"`，
 * `reference/agents/packages/sdk/src/types/index.ts:295-306`，形状一格未改）。
 */
export const AUTO_REFRESH_CELL = "autoRefreshTools";

/** 三档取值：与盘上那一格同一个集合 */
export const AUTO_REFRESH_TIERS = ["inner-loop-start", "outer-loop-start", "off"] as const;

export type AutoRefreshTier = (typeof AUTO_REFRESH_TIERS)[number];

/**
 * 这一格没写（或者老配置里根本没有它）时按哪一档算：出厂那一档。
 *
 * 旧版同一处的注释写着「缺省（`undefined`）按 `inner-loop-start` 算 —— 装配方读它时不要写
 * 「undefined 就不装」」；出厂 `config.json` 里这一格也写着它（出厂清单那一份 `config.json`（`factory/index.ts`）），
 * 这一份常量是「盘上那份被删掉一格」时的同一个答案。
 */
export const FACTORY_TIER: AutoRefreshTier = "inner-loop-start";

/** 一格取值在不在那三档里 */
export function isTier(value: unknown): value is AutoRefreshTier {
  return typeof value === "string" && (AUTO_REFRESH_TIERS as readonly string[]).includes(value);
}

/** 认领表里这一格的键（配置没有 `ext` 那一袋，这个键只用来点名认领方、拦重键） */
const CLAIM_KEY = "auto-refresh";

/**
 * 这一颗的认领（`app/Rows.ts` 的 `claim("config", …)`）：`config.json` 的 {@link AUTO_REFRESH_CELL} 那一格
 * 归自动刷新这一颗。
 *
 * `checkFile` 只拒「写了一个谁也不认得的档」：这一格**不在**不算写错 —— 缺它按 {@link FACTORY_TIER} 跑
 * 是老配置与手写那一份的正常样子（`tierReader` 那一句，旧版同一条），而要求它必须在，等于任何一笔
 * 与它无关的 `config.update` 都会被一份老 `config.json` 拒掉，且用户只能靠手改文件脱身。
 */
export const autoRefreshConfigCells: RowCells = {
  key: CLAIM_KEY,
  fileKey: AUTO_REFRESH_CELL,
  // 配置那一份没有抬顶格那一步（文件里那一格就是过线的形状）；`fold` 是 `RowCells` 共享的那一格
  fold: () => ({}),
  checkFile: (document) => {
    const written = document[AUTO_REFRESH_CELL];
    if (written === undefined || isTier(written)) return;
    throw new HostError(
      "invalid-params",
      "input-invalid",
      `配置里「${AUTO_REFRESH_CELL}」那一格只能是 ${AUTO_REFRESH_TIERS.join("、")} 之一，收到的是 ${JSON.stringify(written)}`,
    );
  },
};
