/**
 * 本机凭证的交付：`<数据根>/run/token.v2` 里放着这一台本机客户端要用的那一串明文。
 *
 * 客户端从同一个数据根读走它，因此不必有人手抄令牌。对外实例不写这个文件（那一档在命令行里判）：
 * 一台对外监听的机器上的凭证，只能由人现造一串再分发给要连的设备。
 * 这里会出什么错：每次启动都造一串新的 —— 客户端下次拿着上一次读走的那一串来连，就连不上了。
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import type { Credentials } from "./Credentials.js";

/**
 * 保证 `file` 里放着库认得的那一串明文。
 *
 * 判据只有「库里认不认这一串」：文件不在、内容为空、那一串已吊销，三种处境的结论相同，都不该继续
 * 交付，所以不各写一支。认的那一串原样留着、不重写 —— 重写等于换一串新的，也就是上面那条错。
 */
export function ensureLocalToken(credentials: Credentials, file: string): void {
  // 写进去的内容带一个换行，读回来必须先 `trim`：拿带换行的原样去 `verify` 永远查不到，
  // 于是每次启动都会新造一串
  const delivered = localToken(file);
  if (delivered !== "" && credentials.verify(delivered) !== undefined) return;

  const { token } = credentials.create("local");
  // `run/` 在首次启动时还不存在，而 `writeFileSync` 只写文件、不建目录
  mkdirSync(dirname(file), { recursive: true });
  // 0o600：这份文件里是可直接拿去连的明文，同机别的用户不该读得到
  writeFileSync(file, `${token}\n`, { mode: 0o600 });
}

/**
 * 文件里那一串明文（去掉换行）；文件不在、或者那一行是空的，都是空串。
 *
 * 空串由调用方判：交付那一侧（{@link ensureLocalToken}）拿它当「库里那串不在了，得再造一次」，
 * 连接那一侧拿它当「这台机器的数据根上还没有谁交付过令牌」。两种处置相反，所以这一格只读文件，
 * 不自己抛也不自己造。
 */
export function localToken(file: string): string {
  try {
    return readFileSync(file, "utf8").trim();
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw cause;
  }
}
