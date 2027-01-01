import type { Translator } from "./translator/index.js";

export const DATA_GENERATION = 2;

const GENERATION_FIELD = "version";

export function stamped(document: object): Record<string, unknown> {
  const { [GENERATION_FIELD]: _foreign, ...rest } = document as Record<string, unknown>;
  return { [GENERATION_FIELD]: DATA_GENERATION, ...rest };
}

export function ownGenerationProblem(
  document: Record<string, unknown>,
  where: string,
  t: Translator,
): string | null {
  const value = document[GENERATION_FIELD];
  if (value === DATA_GENERATION) return null;
  if (value === undefined) {
    return t(
      '"{where}" is not a file of this version: every file this version writes carries "version": {generation}, but this file has no "version": {generation} field. The file may have been left by an older version or copied from elsewhere; this version will neither read it nor replace it automatically: move it away (or set the field back to {generation}) and a fresh one will be generated on the next start.',
      { where, generation: DATA_GENERATION },
    );
  }
  return t(
    '"{where}" is not a file of this version: every file this version writes carries "version": {generation}, but this file says "version": {shown}. The file may have been left by an older version or copied from elsewhere; this version will neither read it nor replace it automatically: move it away (or set the field back to {generation}) and a fresh one will be generated on the next start.',
    { where, generation: DATA_GENERATION, shown: shown(value) },
  );
}

function shown(value: unknown): string {
  return JSON.stringify(value) ?? String(value);
}
