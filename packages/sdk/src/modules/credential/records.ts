/** 凭证行：一行一串令牌，库里只留它的摘要。行形状由 schema 派生，存储与命令行读的是同一份。 */
import { z } from "zod";

/**
 * 一行凭证。
 *
 * `digest` 是明文那一串的 SHA-256（十六进制）：明文本身在库里没有第二处，这一格是它唯一的痕迹，
 * 所以「库里有什么」与「谁能还原出那一串」是两件事 —— 后者只有造出来的那一次。
 * `revokedAt` 为 `null` 是还没吊销。吊销过的行不删：认不出来的一串与吊销过的一串，在客户端那一侧
 * 都是「连不上」，而在这一侧「它曾经存在过」是查得回来的事实。
 * 这里会出什么错：多存一格明文（或它的前缀）好让 `list` 认得出是哪一串 —— 那一格一旦落盘，
 * 库文件就成了一份可以直接拿去连的凭证清单。
 */
export const credentialRowSchema = z.object({
  id: z.string(),
  /** 明文的 SHA-256，小写十六进制。校验与建行共用同一处算式，口径不一致就等于验证不了自己发出的令牌 */
  digest: z.string(),
  /** 人给的备注：认得出这一串是发给哪台设备的。空串是没写 */
  note: z.string(),
  createdAt: z.number(),
  /** `null` 是还没吊销；非空就是失效的那一刻（重复吊销不刷新它） */
  revokedAt: z.number().nullable(),
});

export type CredentialRow = z.infer<typeof credentialRowSchema>;
