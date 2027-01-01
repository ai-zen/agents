import { asArray, asRecord, textOf } from "../../app/document.js";

export function rowsOf(value: unknown): readonly Record<string, unknown>[] {
  return asArray(value).map((row) => asRecord(row));
}

export function idOf(row: Record<string, unknown>): string | undefined {
  return textOf(row.id);
}

export function endpointIdOf(row: Record<string, unknown>): string | undefined {
  return textOf(row.endpoint_id);
}

export function findById(
  rows: readonly Record<string, unknown>[],
  id: string,
): Record<string, unknown> | undefined {
  return rows.find((row) => idOf(row) === id);
}

export function findIndexById(rows: readonly Record<string, unknown>[], id: string): number {
  return rows.findIndex((row) => idOf(row) === id);
}

export function replaceById(
  rows: readonly Record<string, unknown>[],
  id: string,
  next: Record<string, unknown>,
): Record<string, unknown>[] {
  return rows.map((row) => (idOf(row) === id ? next : row));
}

export function removeById(
  rows: readonly Record<string, unknown>[],
  id: string,
): Record<string, unknown>[] {
  return rows.filter((row) => idOf(row) !== id);
}
