/** `agents-host acp`：stdio 上的 ACP agent，一条连接翻成对常驻宿主的一串过程调用。 */
import { Readable } from "node:stream";

import { ndJsonStream } from "@agentclientprotocol/sdk/experimental/v2";

import { pathsFor } from "../paths.js";
import { AcpAgent } from "./agent.js";
import { ensureHost } from "./ensureHost.js";
import { connectHost } from "./hostClient.js";

export interface AcpOptions {
  readonly dataRoot: string;
}

/**
 * 走到 stdin 结束为止：那时逐条退订、清活跃表、退出 0。
 * stdout 上只有 ACP 帧 —— 读、写与「一行一条」那条边界都在 SDK 的 `ndJsonStream` 里，
 * 日志一律走 stderr；这里往里写别的东西，对端整条流都解析不动了。
 * 这里会出什么错：宿主不在时直接退出，编辑器那边只看到一条「进程没了」，看不出是这台机器上
 * 一台宿主都没起 —— 所以宿主不在就自己拉起一台。
 */
export async function runAcp(options: AcpOptions): Promise<number> {
  const paths = pathsFor(options.dataRoot);
  const hostAt = await ensureHost(paths);

  // 一条连接走到尾：这个进程里不再连第二次
  const host = await connectHost(hostAt.info.url);
  // 自己拉起的那一台留着服务别人：放开引用，本进程退出时它不跟着走
  hostAt.spawned?.unref();
  writeStderr(`acp: connected to ${hostAt.info.url} (data root: ${paths.dataRoot})`);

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

  const agent = new AcpAgent(host, hostAt.info.version);
  try {
    await agent.serve(stream);
  } finally {
    await host.close();
  }
  return 0;
}

function writeStderr(line: string): void {
  process.stderr.write(`${line}\n`);
}
