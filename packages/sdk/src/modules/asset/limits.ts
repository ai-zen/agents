/**
 * 一份素材的几个数：一张最多多少字节，以及一份 base64 交上来是多少字节。
 *
 * 为什么单独立一份：这两个数三个地方要读 —— 上传那一条（`asset/upload.ts`）、ACP 那一层在落域之前
 * 先量一次（`acp/promptText.ts`）、以及它的用例。住在过程那一份文件里的话，另外两处就得 import 一个
 * 出口的控制器（`asset/procedures.ts`）只为了拿一个常量。
 */

/**
 * 一张素材的上限：4MB（用户拍定的那一个数，`prd/09-attachments.md` 与账 7.1 同一个数）。
 *
 * 数值只在这里写一次：超出上限报错、不截断 —— 截断过的图片是另一张图，用户还会以为它完整地发出去了。
 * 旧版同一个数在 `modules/api/asset.ts:36`（`MAX_ASSET_BYTES`），粘贴那条路的 4MB 是它的客户端一半。
 */
export const MAX_ASSET_BYTES = 4 * 1024 * 1024;

/**
 * base64 字符串对应的字节数（不含空白），不解码。
 *
 * 它只在体积判据上用：这条通道上来的字节是 base64，量与落盘前先量一次，超限的那一份连解码都不必做。
 * 旧版同一个函数在 SDK 的 `shared/content-blocks.ts:74`（`base64ByteLength`），公式照搬。
 *
 * 导出是给 ACP 那一层用的（`acp/promptText.ts`）：一个带图的 `session/prompt` 在落域之前也要量一次，
 * 那一层不该再抄一份公式 —— 两处量出来的数不一样时，超限的图会先过了一层、到了这里才被拒。
 */
export function base64ByteLength(base64: string): number {
  const length = base64.replace(/\s/g, "").length;
  if (length === 0) return 0;
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((length * 3) / 4) - padding);
}
