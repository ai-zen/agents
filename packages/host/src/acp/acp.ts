/** `agents-host acp`：stdio 上的 ACP agent，一条连接翻成对常驻宿主的一串过程调用。 */
import { pathsFor } from "../paths.js";
import { AcpAgent } from "./agent.js";
import { ensureHost } from "./ensureHost.js";
import { connectHost } from "./hostClient.js";
import { parseFrame, readLines } from "./jsonrpc.js";

export interface AcpOptions {
  readonly dataRoot: string;
}

/**
 * 走到 stdin 结束为止：那时逐条退订、清活跃表、退出 0。
 * stdout 上只有 ACP 帧，日志一律走 stderr。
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

  const agent = new AcpAgent(host, hostAt.info.version);
  try {
    for await (const line of readLines(process.stdin)) {
      await agent.handle(parseFrame(line));
    }
  } finally {
    agent.close();
    await host.close();
  }
  return 0;
}

function writeStderr(line: string): void {
  process.stderr.write(`${line}\n`);
}
