import { imageSize } from "image-size";

export function probeImageSize(bytes: Uint8Array): { width: number; height: number } | undefined {
  try {
    const size = imageSize(bytes);

    const first = size.images?.[0] ?? size;
    if (first.width === undefined || first.height === undefined) return undefined;
    return { width: first.width, height: first.height };
  } catch {

    return undefined;
  }
}
