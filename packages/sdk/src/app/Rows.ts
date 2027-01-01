import type { Log } from "./ports.js";
import type { RecordUndo } from "./scope.js";
import type { Translator } from "./translator/index.js";

export type RowEntity = "session" | "agent";

export interface RowCreationFacts {
  readonly lineage: string | null;
}

export interface RowCells {
  readonly key: string;

  readonly fold: (row: { readonly ext: Record<string, unknown> }) => Record<string, unknown>;

  readonly defaults?: (created: RowCreationFacts) => Record<string, unknown>;

  readonly fileKey?: string;

  readonly fromFile?: (
    value: unknown,
    where: string,
    log: Log,
    t: Translator,
  ) => Record<string, unknown>;

  readonly checkFile?: (document: Record<string, unknown>, t: Translator) => void;
}

export class Rows {
  private readonly byEntity = new Map<RowEntity, Map<string, RowCells>>();

  private readonly record: RecordUndo | undefined;

  constructor(record?: RecordUndo) {
    this.record = record;
  }

  claim(entity: RowEntity, cells: RowCells): void {
    let table = this.byEntity.get(entity);
    if (table === undefined) {
      table = new Map();
      this.byEntity.set(entity, table);
    }
    const taken = table.get(cells.key);
    if (taken !== undefined) {
      throw new Error(
        `row extension "${cells.key}" (${entity}) is registered twice: a field can be claimed by one module only`,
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
