/**
 * 凭证域：一串令牌一行，库里只存摘要。
 *
 * 明文只在 `create()` 的回值里出现那一次：此后再没有任何一处能把它读回来 —— 库里那一格是 SHA-256，
 * 这一层也不留内存里的副本。要再交一次就只能再吊销再造，这是有意的取舍：多留一份可读的明文，
 * 就多一处能把它漏进日志或库文件的地方。
 * 这里会出什么错：为了「列表里看得出是哪一串」存下明文的前缀，或者把明文顺手写进 `note`。
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";

import type { App } from "../../app/App.js";
import type { CredentialRow } from "./records.js";

export type CredentialsDeps = Pick<App, "store" | "clock">;

export class Credentials {
  constructor(private readonly app: CredentialsDeps) {}

  /**
   * 造一串，交回那一行与明文。明文只此一次。
   * `note` 是给人的：它进库、进 `list` 的输出，所以不许把明文塞进去（见文件头）。
   */
  create(note: string): { credential: CredentialRow; token: string } {
    // 32 字节的随机串：把这一串交给设备之后它就是一个凭据，可猜的长度等于没有凭证这回事
    const token = randomBytes(32).toString("base64url");
    const credential: CredentialRow = {
      id: randomUUID(),
      digest: digestOf(token),
      note,
      createdAt: this.app.clock.now(),
      revokedAt: null,
    };
    this.app.store.credentials.put(credential);
    return { credential, token };
  }

  /** 全部凭证，后造的排在前面 */
  list(): CredentialRow[] {
    return this.app.store.credentials.list();
  }

  /**
   * 吊销一行，交回那一行与「这次之前就已经吊销过」。
   *
   * 重复吊销不抛错也不刷新 `revokedAt`：它说的是「什么时候失效」，第二次点不是失效的时刻。
   * 这一格由回值交出去，而不是让调用方先 `list` 再 `revoke` —— 那两次读之间别人的一次吊销会让
   * 输出的句子与库里的事实对不上。
   *
   * id 认不出来时交回 `undefined`：调用点分得清「没有这一行」与「吊销成功了」，命令行说一句英文、
   * 将来的过程表说一句 `HostError`，两处各自说自己那一句。
   */
  revoke(id: string): { credential: CredentialRow; alreadyRevoked: boolean } | undefined {
    const current = this.app.store.credentials.get(id);
    if (current === undefined) return undefined;

    const credential: CredentialRow = { ...current, revokedAt: current.revokedAt ?? this.app.clock.now() };
    this.app.store.credentials.put(credential);
    return { credential, alreadyRevoked: current.revokedAt !== null };
  }

  /**
   * 这一串明文还认不认：交回它对应的那一行，认不出来（或已吊销）就是 `undefined`。
   * `verify` 的一族判断里 `undefined` 就是「不能用」——调用点问的是「这把还能不能用」，不是
   * 「为什么不能」，所以不另加一档错误来区分「没造过」与「吊销了」：两者的结论相同。
   */
  verify(token: string): CredentialRow | undefined {
    const row = this.app.store.credentials.byDigest(digestOf(token));
    if (row === undefined || row.revokedAt !== null) return undefined;
    return row;
  }
}

/** 建行与校验共用这一处：两边的口径不一致，就等于验证不了自己刚发出去的令牌 */
function digestOf(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}
