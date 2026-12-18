/**
 * `agents-host acp` 的活：把这一根 stdio 上的 ACP 帧原样接到那一台 App 上的一道口子。
 *
 * 那一台 App 已经开着（这台机器上一份数据根只有一台），它上面那道口子是两条过程：`acp.attach`
 * （订阅：App → 编辑器）与 `acp.frame`（改：编辑器 → App），两条凭同一串 `connectionId` 认作同一条
 * 连接。这一层是一根管子，不是一座翻译层 —— stdin 一行进来原样送上去、回来的帧原样写 stdout；它不
 * 解析 ACP，也不把 ACP 的方法折成过程表上的别的名字（`session.push` 那一类）。认方法与参数是 App 上
 * `acp/agent.ts` 那一层的事。
 *
 * 两条 stdio 纪律（`TRD.md` §17.1）在启动器这一侧同样成立：`stdout` 里只写 ACP 帧，日志与错话一律
 * `stderr` —— 编辑器读到半个英文句子就会当成一条坏帧。
 */
import { randomUUID } from "node:crypto";
import { createInterface, type Interface } from "node:readline";

import { pathsFor } from "@ai-zen/agents-sdk/host";
import {
  connectHostApi,
  localToken,
  type ConnectedHostApi,
} from "@ai-zen/agents-sdk/server-client";

export type AcpPipeOutcome =
  { readonly ok: true } | { readonly ok: false; readonly sentence: string };

/** 投不进去的那一句：与 `send/send.ts` 同一形状（英文成品句，直接写 stderr） */
function refused(sentence: string): AcpPipeOutcome {
  return { ok: false, sentence };
}

function describe(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/**
 * 接上去，一直说到编辑器关了 stdin（正常收场，`ok: true`）或者半路上断了（`ok: false` 加一句话）。
 *
 * 令牌从 `<数据根>/v2/run/token` 读：本机那一串是那一台 App 起来时交下来的（`TrpcServe.start`），
 * 与别的客户端交的是同一道闸。它不在时没有别的办法证明自己是这台机器上的人，那就说一句。
 */
export async function pipeAcp(options: {
  readonly dataRoot: string;
  readonly url: string;
}): Promise<AcpPipeOutcome> {
  const paths = pathsFor(options.dataRoot);
  const token = localToken(paths.tokenFile);
  if (token === "") {
    return refused(`Cannot present an app token: "${paths.tokenFile}" holds none`);
  }

  let connected: ConnectedHostApi;
  try {
    connected = await connectHostApi(options.url, { token });
  } catch (cause) {
    return refused(`Cannot connect to the app at ${options.url}: ${describe(cause)}`);
  }

  const connectionId = randomUUID();
  /** 编辑器那一头（stdin）：订阅挂上之后才接上它 —— 早接会丢行（见下） */
  let lines: Interface | undefined;
  try {
    /** 那条连接收场时（App 收了尾、或者这一条被拆了）把读 stdin 那一头收掉：不收就退不出来 */
    const stream = await connected.api["acp.attach"].subscribe(
      { connectionId },
      (frame) => {
        process.stdout.write(`${frame.frame}\n`);
      },
      () => {
        lines?.close();
      },
    );
    // 订阅真的挂上了，那一道口子才算开出来：不等它，头几句 `acp.frame` 会答「这台 App 上没有这条连接」
    await stream.settled;
    // stdin 在这之后才接上：`readline` 一造出来就开始读，而在上面那两手的 `await` 期间进来的行没
    // 有人接（它不排队）—— 早造一句，编辑器开场的 `initialize` 就是那一条丢掉的
    lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
    try {
      for await (const line of lines) {
        if (line === "") continue;
        await connected.api["acp.frame"].mutate({ connectionId, frame: line });
      }
    } finally {
      stream.stop();
    }
    return { ok: true };
  } catch (cause) {
    return refused(`Cannot speak ACP on the app at ${options.url}: ${describe(cause)}`);
  } finally {
    lines?.close();
    await connected.close();
  }
}
