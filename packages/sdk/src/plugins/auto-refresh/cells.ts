import type { SettingEntry } from "../../modules/settings/Settings.js";

export const AUTO_REFRESH_CELL = "autoRefreshTools";

export const AUTO_REFRESH_TIERS = ["inner-loop-start", "outer-loop-start", "off"] as const;

export type AutoRefreshTier = (typeof AUTO_REFRESH_TIERS)[number];

export const FACTORY_TIER: AutoRefreshTier = "inner-loop-start";

export const autoRefreshSetting: SettingEntry<AutoRefreshTier> = {
  key: AUTO_REFRESH_CELL,
  type: "string",
  values: AUTO_REFRESH_TIERS,
  default: FACTORY_TIER,
  label: "往目录里放了工具、技能、服务器之后，模型什么时候看得见",
};
