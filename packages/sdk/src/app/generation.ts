import type { Translator } from "./translator/index.js";

export const DATA_GENERATION = 2;

export const GENERATION_FIELD = "version";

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
      '「{where}」不是当前版本的文件：当前版本写出的文件均为 "version": {generation}，但该文件里没有 "version": {generation} 这个字段。该文件可能由旧版本留下，或从别处复制而来；当前版本不会读取它，也不会自动替换：请将它移走（或将字段改回 {generation}），下次启动时会重新生成一份。',
      { where, generation: DATA_GENERATION },
    );
  }
  return t(
    '「{where}」不是当前版本的文件：当前版本写出的文件均为 "version": {generation}，但该文件写的是 "version": {shown}。该文件可能由旧版本留下，或从别处复制而来；当前版本不会读取它，也不会自动替换：请将它移走（或将字段改回 {generation}），下次启动时会重新生成一份。',
    { where, generation: DATA_GENERATION, shown: shown(value) },
  );
}

function shown(value: unknown): string {
  return JSON.stringify(value) ?? String(value);
}
