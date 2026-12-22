export const MAX_ASSET_BYTES = 4 * 1024 * 1024;

export function base64ByteLength(base64: string): number {
  const length = base64.replace(/\s/g, "").length;
  if (length === 0) return 0;
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((length * 3) / 4) - padding);
}
