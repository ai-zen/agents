/**
 * 从字节里量一次宽高。
 *
 * 这一件事以前是手写的 106 行（旧版 `reference/agents/packages/host/src/modules/asset/probe.ts`
 * 同一份）：只认 PNG 与 JPEG 的文件头，认不出就是 `undefined`。手写那一份的成本不在行数，在
 * 「以后来别的格式」—— 粘贴一张 GIF 或 WebP 今天就量不出来，而每加一种就要再写一段偏移量。
 * 现在交给 `image-size`：它认 PNG / JPEG / GIF / WebP / BMP / TIFF / SVG / AVIF / HEIC 等一串格式，
 * 新增格式是它的事。
 *
 * 量不出仍然是 `undefined`，不重试、不告警：尺寸只给界面排版用（占位框按比例撑开），拿不到就是
 * 「未知」，界面按未知排一行。为这两个数字去解码整张图、或者为一张认不出格式的文件报警，代价都
 * 比「这两个数字拿不到」大。`Assets.put` 那边也是 `...probeImageSize(bytes)` 展开，量不出时行上
 * 就没有那两格。
 */
import { imageSize } from "image-size";

export function probeImageSize(bytes: Uint8Array): { width: number; height: number } | undefined {
  try {
    const size = imageSize(bytes);
    // 有些格式（多帧 GIF/WebP、ICO）交的是「每一帧一组」，取第一帧：历史里那一格只说这张图大概多大
    const first = size.images?.[0] ?? size;
    if (first.width === undefined || first.height === undefined) return undefined;
    return { width: first.width, height: first.height };
  } catch {
    // 认不出的格式、字节不够、结构不对：同一种结局。它不影响落域（mime 由调用方给），
    // 只是行上没有那两格
    return undefined;
  }
}
