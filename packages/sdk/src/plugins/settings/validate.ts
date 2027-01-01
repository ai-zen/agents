import type { Translator } from "../../app/translator/index.js";
import type { SettingEntry } from "./types.js";

export function accepts(entry: SettingEntry, value: unknown): boolean {
  if (entry.type === "boolean") return typeof value === "boolean";
  if (entry.type === "number") return withinRange(entry, value);
  if (typeof value !== "string") return false;
  return entry.values === undefined || entry.values.includes(value);
}

function withinRange(entry: SettingEntry, value: unknown): boolean {
  if (typeof value !== "number" || !Number.isFinite(value)) return false;
  const { min, max } = entry.range ?? {};
  if (min !== undefined && value < min) return false;
  if (max !== undefined && value > max) return false;
  return true;
}

export function requirementOf(entry: SettingEntry, t: Translator): string {
  if (entry.type === "boolean") return t("只能为 true 或 false");
  if (entry.type === "number") return `${t("必须是一个数字")}${rangeOf(entry, t)}`;
  if (entry.values !== undefined) {
    return t("只能为 {values} 之一", { values: entry.values.join(t("、")) });
  }
  return t("必须是一个字符串");
}

function rangeOf(entry: SettingEntry, t: Translator): string {
  const { min, max } = entry.range ?? {};
  if (min !== undefined && max !== undefined) {
    return t("，取值范围为 {min} 到 {max}", { min, max });
  }
  if (min !== undefined) return t("，不得小于 {min}", { min });
  if (max !== undefined) return t("，不得大于 {max}", { max });
  return "";
}

export function shown(value: unknown): string {
  return JSON.stringify(value) ?? String(value);
}
