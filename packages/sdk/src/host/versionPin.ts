/**
 * `<数据根>/run/next-version.v2.json`：下次该跑哪一版。
 *
 * 与同目录的 `host.v2.json` 是两件事：那个说「此刻谁在服务」，这个说「下一拍该跑哪一版」。宿主不
 * 自己拉起自己，所以这件事只能记在磁盘上，由启动方式去读（照旧版
 * `reference/agents/packages/host/src/infra/versionPin.ts`）。
 */
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { z } from "zod";

export interface VersionPin {
  readonly version: string;
  readonly requestedAt: string;
}

/** 与上面的接口逐字段对齐；两个值都只是字符串，内容对不对不归这里管 */
const versionPinSchema = z.object({ version: z.string(), requestedAt: z.string() });

/**
 * 读 pin。文件不在、读不出来、形状不对都当「没有 pin」—— 它只是启动方式的一条提示，坏了不该
 * 拦住启动。坏文件不在这里删：这份文件由 {@link writeVersionPin} 原子替换，半截的只可能是有人
 * 手改到一半，替人删掉一个正在编辑的文件比留着它更糟。
 */
export function readVersionPin(path: string): VersionPin | undefined {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw cause;
  }
  try {
    const parsed = versionPinSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : undefined;
  } catch {
    // 解析失败与形状不对是同一件事：这一份用不出来，等于没有 pin
    return undefined;
  }
}

/**
 * 写 pin：先写同目录临时文件再 `rename`（与 `../server/HostFile.ts` 的 `writeHostFile` 同一套）。
 * 启动方式随时可能在读，读到半截文件只会被当成「没有 pin」，那一次升级就白等了。
 * 临时名带进程号：同一个数据根上万一有两台同时写，谁也不覆盖谁的半成品。
 */
export function writeVersionPin(path: string, pin: VersionPin): void {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(pin, null, 2)}\n`, "utf8");
  try {
    renameSync(temporary, path);
  } catch (cause) {
    rmSync(temporary, { force: true });
    throw cause;
  }
}

/** 清 pin；不在就什么都不做。清完再清一次也不该报错：正常关闭与升级收尾都会走到这里 */
export function clearVersionPin(path: string): void {
  rmSync(path, { force: true });
}
