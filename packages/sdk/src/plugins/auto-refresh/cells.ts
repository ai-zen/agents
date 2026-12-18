/**
 * 自动刷新这一颗在**设置**里的那一格（`TRD.md` §18.2）：刷新的时机那个键归这一颗。
 *
 * 登记发生在 `install` 里（`app.settings.register`）—— 那是装配期的一个动作，与 `app.rows.claim`、
 * `app.provide` 同形的一步。不装这一颗，那一格就不在设置对象里：读不到（问它就是装配错）、界面上也
 * 没有那一行。这与 §4.2 那句「不装哪个模块，它那几格就不存在」是同一句话的两种底子。
 *
 * 这一份上一版是**认领**（`app/rows` 的 `claim("config", …)`：`fileKey` 加写盘前那一判）。长成登记之后
 * 多出来的是类型、默认、取值集合与一句人话 —— 写盘前那一判没有了：值合不合登记由设置那一域按登记校，
 * 不需要这一颗再写一遍（写坏了值的点名也在那一处，同一个坏值只说一次）。
 */
import type { SettingEntry } from "../../modules/settings/Settings.js";

/**
 * 这一格在 `settings.json` 里的名字（顶层键），也是 `settings.get` 交回那一份里那一格的名字。
 *
 * 旧版那一格是 `autoRefreshTools?: "inner-loop-start" | "outer-loop-start" | "off"`
 * （`reference/agents/packages/sdk/src/types/index.ts:295-306`），形状一格未改。
 */
export const AUTO_REFRESH_CELL = "autoRefreshTools";

/** 三档取值：与盘上那一格同一个集合 */
export const AUTO_REFRESH_TIERS = ["inner-loop-start", "outer-loop-start", "off"] as const;

export type AutoRefreshTier = (typeof AUTO_REFRESH_TIERS)[number];

/**
 * 出厂那一档（这一格的默认值：写进登记、不落用户文件）。
 *
 * 旧版同一处的注释写着「缺省（`undefined`）按 `inner-loop-start` 算 —— 装配方读它时不要写
 * 「undefined 就不装」」；出厂 `config.json` 里这一格也写着它，这一份常量是「用户没改过这一格」时的
 * 同一个答案。
 */
export const FACTORY_TIER: AutoRefreshTier = "inner-loop-start";

/** 这一颗的登记：一格，五样都由它给（键 / 类型 / 取值集合 / 默认 / 一句人话） */
export const autoRefreshSetting: SettingEntry<AutoRefreshTier> = {
  key: AUTO_REFRESH_CELL,
  type: "string",
  values: AUTO_REFRESH_TIERS,
  default: FACTORY_TIER,
  label: "往目录里放了工具、技能、服务器之后，模型什么时候看得见",
};
