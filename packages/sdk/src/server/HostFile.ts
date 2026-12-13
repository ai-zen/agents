/**
 * 发现文件：这台机器上谁在服务 —— 进程号、连过去的那条地址、版本、数据根、起来那一刻。
 *
 * 文件在哪儿是产品决定（这一版是 `<数据根>/run/host.v2.json`，旧版那一份 `host.json` 不碰），所以这一层只收一个路径入参，不拼
 * 数据根：读它的是客户端、拉起它的是启动方式，两处与宿主说的是同一个位置。
 *
 * 地址是实际监听起来的那一条，不是启动参数里的：`--port 0` 由系统分配，除了这里没有第二处知道
 * 该连哪个端口。
 */
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { z } from "zod";

/** 与文件里那几格逐字段对齐；`pid` 是不是一个还活着的进程由探活那一处判，这里只判类型 */
const hostFileSchema = z.object({
  pid: z.number(),
  url: z.string(),
  version: z.string(),
  dataRoot: z.string(),
  startedAt: z.string(),
});

export type HostFileInfo = z.infer<typeof hostFileSchema>;

/**
 * 文件不在、不是一个 JSON 对象、字段缺失或类型不对，一律当「没有谁在服务」。
 * 坏掉的那一份留着不清：下一台宿主起来时用新的一份盖掉它，而读的人顺手删别人的文件不是它该做的事。
 * 这里会出什么错：把「读不出来」当成「有人占着」，那台机器上明明一台都没起，第二台却退出去了。
 */
export function readHostFile(path: string): HostFileInfo | undefined {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw cause;
  }
  try {
    const parsed = hostFileSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : undefined;
  } catch {
    // 解析失败与形状不对是同一件事：这一份用不出来
    return undefined;
  }
}

/**
 * 先写临时名再 rename：写到一半被杀时，读的人看到的还是上一份，不会是半份 JSON。
 * 临时名带进程号：同一个数据根上万一有两台同时写，谁也不覆盖谁的半成品。
 */
export function writeHostFile(path: string, info: HostFileInfo): void {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(info, null, 2)}\n`, "utf8");
  try {
    renameSync(temporary, path);
  } catch (cause) {
    rmSync(temporary, { force: true });
    throw cause;
  }
}

/** 文件本来就不在不算失败：收尾那一趟会被重复执行，删第二次不该报错 */
export function clearHostFile(path: string): void {
  rmSync(path, { force: true });
}

/**
 * 那个进程号还在不在。
 *
 * `process.kill(pid, 0)` 不发信号，只做存在性探测：`ESRCH` 是「没有这个进程」。`EPERM` 是
 * 「进程在，只是不归当前用户」，`process.kill` 在权限不足时连信号都不发就返回它，所以它算活着 ——
 * 别的用户起的宿主正是这一种，判成不在会让本机再起一个。
 */
export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (cause) {
    return (cause as NodeJS.ErrnoException).code !== "ESRCH";
  }
}
