import type { Log } from "./ports.js";
import type { RecordUndo } from "./scope.js";

export type RowEntity = "session" | "definition";

export interface RowCreationFacts {
  readonly lineage: string | null;
}

export interface RowCells {
  readonly key: string;

  readonly fold: (row: { readonly ext: Record<string, unknown> }) => Record<string, unknown>;

  readonly defaults?: (created: RowCreationFacts) => Record<string, unknown>;

  readonly fileKey?: string;

  readonly fromFile?: (value: unknown, where: string, log: Log) => Record<string, unknown>;

  readonly checkFile?: (document: Record<string, unknown>) => void;
}

export class Rows {
  private readonly byEntity = new Map<RowEntity, Map<string, RowCells>>();

  constructor(private readonly record?: RecordUndo) {}

  claim(entity: RowEntity, cells: RowCells): void {
    let table = this.byEntity.get(entity);
    if (table === undefined) {
      table = new Map();
      this.byEntity.set(entity, table);
    }
    const taken = table.get(cells.key);
    if (taken !== undefined) {
      throw new Error(
        `行扩展字段「${cells.key}」（${entity}）被两个模块同时注册：同一字段只能由一个模块注册，` +
          `请更换键名，或将两处合并为一个模块`,
      );
    }
    table.set(cells.key, cells);

    const inTable = table;
    this.record?.(() => inTable.delete(cells.key));
  }

  claims(entity: RowEntity): readonly RowCells[] {
    return [...(this.byEntity.get(entity)?.values() ?? [])];
  }
}

export function foldRowCells(
  claims: readonly RowCells[],
  row: { readonly ext: Record<string, unknown> },
): Record<string, unknown> {
  let wire: Record<string, unknown> = { ...row };
  for (const one of claims) wire = { ...wire, ...one.fold(row) };
  return wire;
}
