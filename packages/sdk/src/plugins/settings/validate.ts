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

export function rejectedValueMessage(
  entry: SettingEntry,
  key: string,
  value: unknown,
  t: Translator,
): string {
  const shownValue = shown(value);
  if (entry.type === "boolean") {
    return t('Setting "{key}" does not accept the value {value}: the field must be true or false', {
      key,
      value: shownValue,
    });
  }
  if (entry.type === "number") {
    const { min, max } = entry.range ?? {};
    if (min !== undefined && max !== undefined) {
      return t(
        'Setting "{key}" does not accept the value {value}: the field must be a number between {min} and {max}',
        { key, value: shownValue, min, max },
      );
    }
    if (min !== undefined) {
      return t(
        'Setting "{key}" does not accept the value {value}: the field must be a number of at least {min}',
        { key, value: shownValue, min },
      );
    }
    if (max !== undefined) {
      return t(
        'Setting "{key}" does not accept the value {value}: the field must be a number of at most {max}',
        { key, value: shownValue, max },
      );
    }
    return t('Setting "{key}" does not accept the value {value}: the field must be a number', {
      key,
      value: shownValue,
    });
  }
  if (entry.values !== undefined) {
    return t(
      'Setting "{key}" does not accept the value {value}: the field must be one of {values}',
      {
        key,
        value: shownValue,
        values: entry.values.join(t(", ")),
      },
    );
  }
  return t('Setting "{key}" does not accept the value {value}: the field must be a string', {
    key,
    value: shownValue,
  });
}

export function ignoredValueWarning(
  entry: SettingEntry,
  key: string,
  file: string,
  raw: string,
  t: Translator,
): string {
  if (entry.type === "boolean") {
    return t(
      'Cannot use {key} of "{file}": this setting must be true or false, so its default is in force (wrote {raw})',
      { key, file, raw },
    );
  }
  if (entry.type === "number") {
    const { min, max } = entry.range ?? {};
    if (min !== undefined && max !== undefined) {
      return t(
        'Cannot use {key} of "{file}": this setting must be a number between {min} and {max}, so its default is in force (wrote {raw})',
        { key, file, raw, min, max },
      );
    }
    if (min !== undefined) {
      return t(
        'Cannot use {key} of "{file}": this setting must be a number of at least {min}, so its default is in force (wrote {raw})',
        { key, file, raw, min },
      );
    }
    if (max !== undefined) {
      return t(
        'Cannot use {key} of "{file}": this setting must be a number of at most {max}, so its default is in force (wrote {raw})',
        { key, file, raw, max },
      );
    }
    return t(
      'Cannot use {key} of "{file}": this setting must be a number, so its default is in force (wrote {raw})',
      { key, file, raw },
    );
  }
  if (entry.values !== undefined) {
    return t(
      'Cannot use {key} of "{file}": this setting must be one of {values}, so its default is in force (wrote {raw})',
      { key, file, raw, values: entry.values.join(t(", ")) },
    );
  }
  return t(
    'Cannot use {key} of "{file}": this setting must be a string, so its default is in force (wrote {raw})',
    { key, file, raw },
  );
}

export function shown(value: unknown): string {
  return JSON.stringify(value) ?? String(value);
}
