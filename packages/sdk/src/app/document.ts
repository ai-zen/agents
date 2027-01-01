export function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

export function asArray(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}

export function textOf(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  return value === "" ? undefined : value;
}

export function describe(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

export const CLIP_LEN = 300;

export function clipText(text: string, max = CLIP_LEN, ellipsis = false): string {
  const oneLine = text.replace(/\s+/g, " ").trim();
  if (oneLine.length <= max) return oneLine;
  return ellipsis ? `${oneLine.slice(0, max)}…` : oneLine.slice(0, max);
}

export function reportUnknownKeys<K>(
  items: readonly K[],
  previous: ReadonlySet<string> | undefined,
  keyOf: (item: K) => string,
  warn: (item: K) => void,
): ReadonlySet<string> {
  const seen = previous ?? new Set<string>();
  const current = new Set<string>();
  for (const item of items) {
    const key = keyOf(item);
    current.add(key);
    if (!seen.has(key)) warn(item);
  }
  return current;
}
