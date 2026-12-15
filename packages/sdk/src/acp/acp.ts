/** `agents-host acp`：stdio 上的 ACP agent，一条连接翻成对常驻宿主的一串过程调用。 */
import { Readable } from "node:stream";

import { ndJsonStream } from "@agentclientprotocol/sdk/experimental/v2";

import { stderrLog } from "../app/ports.js";
import { pathsFor } from "../host/index.js";
import { linkHost } from "../server-client/index.js";
import { AcpAgent } from "./agent.js";

export interface AcpOptions {
  readonly dataRoot: string;
}

/**
 * 走到 stdin 结束为止：那时逐条退订、清活跃表、退出 0。
 * stdout 上只有 ACP 帧 —— 读、写与「一行一条」那条边界都在 SDK 的 `ndJsonStream` 里，
 * 日志一律走 stderr；这里往里写别的东西，对端整条流都解析不动了。
 * 这里会出什么错：宿主不在时直接退出，编辑器那边只看到一条「进程没了」，看不出是这台机器上
 * 一台宿主都没起 —— 所以宿主不在就自己拉起一台。
 *
 * 拉起与连接都在 `linkHost` 里，且不止一次：那一条链接判死之后自己重新读发现文件、不在就再拉起
 * 一台、连上新地址（`hostLink.ts`）。这一层因此只认「一条链接」这一件事：换 url 换几次都不关它，
 * 手里那份引用不变，`finally` 里收掉的也还是这一份。
 *
 * 令牌也在那一层交：这个进程是宿主的一个 ws 客户端，而宿主对每一条连接上的每一次调用都要令牌
 *（`server/trpc.ts` 的 `gate`）。它拉起来的那一台会把本机那一串写进同一个数据根的 `v2/run/token`，
 * `linkHost` 从那里读走它、放进握手那一帧（`hostLink.ts` 的 `localTokenOf`）。这一层不自己读，也
 * 从不把它写进 stdout —— stdout 上只有 ACP 帧（`TRD.md` §17.1）。
 *
 * 那几句话的去处在这里定：`linkHost` 默认一句都不写（它也要跑在 TUI 底下），这一侧的 stderr 本来就是
 * 给人看日志的地方，于是显式给它一个去处 —— 拉起、判死、重新发现、接回来，与从前一样逐行落在这里。
 *
 * `acp: ` 这个前缀也在这里补：`linkHost` 自己那几行**不带**前缀（前缀是「谁在写日志」的口径，由给
 * `log` 的那一方决定，`ai` 那个命令行用同一条链接时不该看到 `acp:`），这一侧给它一个补前缀的去处，
 * 于是这一条 stderr 与从前逐字相同。
 */
export async function runAcp(options: AcpOptions): Promise<number> {
  const paths = pathsFor(options.dataRoot);
  const host = await linkHost(paths, { log: acpLog(writeStderr) });

  const stream = ndJsonStream(
    new WritableStream<Uint8Array>({
      // 等这一笔真的写出去再交回：stdout 是管道，不等就会在一次大答复上把内存堆起来
      write(chunk): Promise<void> {
        return new Promise<void>((flushed) => {
          process.stdout.write(chunk, () => flushed());
        });
      },
    }),
    Readable.toWeb(process.stdin) as ReadableStream<Uint8Array>,
  );

  const agent = new AcpAgent(host, () => host.version());
  try {
    await agent.serve(stream);
  } finally {
    await host.close();
  }
  return 0;
}

/**
 * ACP 这一侧的日志去处：一行一条，写到 stderr。stdout 上只有 ACP 帧（上面那段注释说的是同一件事），
 * 日志一律走这一条 —— 对端解析的是那一整条流，混进一行别的东西它整条都读不动了。
 *
 * 取的是 sdk 那一份默认实现（`stderrLog`）：这个进程不持根 —— 它只有一条到宿主的过程链接，
 * 没有域、没有存储，`AppDeps` 那七格在这里一格都不成立。去处因此是这一层自己的决定，与默认实现
 * 同一份（一处定义，两个用户），不是「没有根就退回 stderr」那件事。
 */
const acpLogOf = stderrLog;
function writeStderr(line: string): void {
  acpLogOf.warn(line);
}

/**
 * 交给 `linkHost` 的那一格：把那几行包一层 `acp: ` 再落到 `write` 上。
 *
 * 为什么前缀在这一侧补、不在 `linkHost` 里写死：那几行是「这条链接上发生了什么」，谁说出去谁定口径。
 * ACP 这一侧的 stderr 上每一行都自称 `acp:`（`agent.ts` 里那些也是），于是这里补上；`ai` 那个命令行
 * 用同一条链接时不补，它看到的就该是它自己的口径。
 *
 * 分开一格（而不是就地写个箭头函数）是为了能拿一个把行收进数组的假去处验这件事，不必真起一条 ACP。
 */
export function acpLog(write: (line: string) => void): (line: string) => void {
  return (line) => write(`acp: ${line}`);
}
