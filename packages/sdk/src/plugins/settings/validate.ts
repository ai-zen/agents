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
  if (entry.type === "boolean") return t(" must be true or false");
  if (entry.type === "number") return `${t(" must be a number")}${rangeOf(entry, t)}`;
  if (entry.values !== undefined) {
    return t(" must be one of {values}", { values: entry.values.join(t(", ")) });
  }
  return t(" must be a string");
}

function rangeOf(entry: SettingEntry, t: Translator): string {
  const { min, max } = entry.range ?? {};
  if (min !== undefined && max !== undefined) {
    return t(" between {min} and {max}", { min, max });
  }
  if (min !== undefined) return t(" of at least {min}", { min });
  if (max !== undefined) return t(" of at most {max}", { max });
  return "";
}

export function shown(value: unknown): string {
  return JSON.stringify(value) ?? String(value);
}
