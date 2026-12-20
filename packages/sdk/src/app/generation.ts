export const DATA_GENERATION = 2;

export const GENERATION_FIELD = "version";

export function stamped(document: object): Record<string, unknown> {
  const { [GENERATION_FIELD]: _foreign, ...rest } = document as Record<string, unknown>;
  return { [GENERATION_FIELD]: DATA_GENERATION, ...rest };
}

export function ownGenerationProblem(
  document: Record<string, unknown>,
  where: string,
): string | null {
  const value = document[GENERATION_FIELD];
  if (value === DATA_GENERATION) return null;
  const why =
    value === undefined
      ? `里没有 "${GENERATION_FIELD}": ${DATA_GENERATION} 这个字段`
      : `写的是 "${GENERATION_FIELD}": ${shown(value)}`;
  return (
    `「${where}」不是这一代的：这一代写下的每一份都是 "${GENERATION_FIELD}": ${DATA_GENERATION}，` +
    `而这个文件${why}。它只可能是上一代留下的、或者从别处拷进来的 —— 这一代不读它，也不替你换一份：` +
    `把它挪走（或者把那个字段改回 ${DATA_GENERATION}），下一次启动会重新播种一份。`
  );
}

function shown(value: unknown): string {
  return JSON.stringify(value) ?? String(value);
}
