/**
 * 线上那一条 ACP 连接（`acp.attach` 与 `acp.frame` 那两条过程开的那道口子）。
 *
 * 交回的还是本地 stdio 那一条的同一个形状（`AcpConnection`），而 ACP 那一层拿到的仍是一对 `AcpStdio`
 * —— `AcpAgent` 不知道对面隔着一根线：编辑器那一头在另一个进程里（`agents-host acp`），它自己那台
 * App 已经开着，于是帧经 ws 上那两条过程进出，而不是经一根管道。
 *
 * 这一层只做两件事：把写出来的一帧摊成一条一条的字符串（下行，`acp.attach` 的订阅一片一片取走）、
 * 把收到的字符串编回字节喂进去（上行，`acp.frame` 一帧一帧送来）。帧的正文它一个字符都不看 ——
 * 认方法与参数是 `agent.ts` 那一层的事。
 *
 * 边界的形状：**一帧 = 一行 NDJSON 的正文，不含结尾那一个换行**。`ndJsonStream` 写出来的每一笔本来
 * 就是 `JSON.stringify(一帧) + "\n"`，所以两头要做的只是把那个换行剥掉、再补回去。
 */
import type { AcpConnection, AcpStdio } from "./AcpExit.js";

export class Remote implements AcpConnection {
  readonly closed: Promise<void>;
  /** 下行那几帧（这台 App → 编辑器）：还没被取走的都排在这里 */
  private readonly down = new Lines();
  /** 上行那一头（编辑器 → 这台 App）：`deliver` 往它里面喂字节 */
  private up: ReadableStreamDefaultController<Uint8Array> | undefined;
  /** ACP 那一层那条连接：帧还是交给它，这一层不碰 */
  private readonly spoken: AcpConnection;
  private readonly text = new TextDecoder();

  /**
   * `open` 是 `AcpExit.attach`：这一层交出那对 `AcpStdio`，ACP 那一层交回那一条连接。
   *
   * 连接自己收场（对端把流关了、`App.stop()` 收了尾）就把下行那一串也结束：订阅那一头因此收场。
   * 不收的话那边的生成器停在一个不会有人再推一帧进来的等待上，而它等的这一条已经没了。
   */
  constructor(open: (io: AcpStdio) => AcpConnection) {
    const io: AcpStdio = {
      write: async (chunk) => {
        for (const line of this.text.decode(chunk).split("\n")) {
          if (line !== "") this.down.push(line);
        }
      },
      read: new ReadableStream<Uint8Array>({
        start: (controller) => {
          this.up = controller;
        },
      }),
    };
    this.spoken = open(io);
    this.closed = this.spoken.closed;
    const end = (): void => {
      this.down.end();
    };
    void this.spoken.closed.then(end, end);
  }

  /** 下行：这一条连接上还没被取走的帧一条一条交出去，这条连接收场那一句就完 */
  frames(): AsyncIterable<string> {
    return this.down.drain();
  }

  /**
   * 上行：编辑器发来的一帧喂进这条连接。
   * 这一条已经收场时什么都不做 —— 那一帧没人接了（`acp.frame` 那一格在查不到这个 id 时就报错，
   * 这里是最末一拍）。
   */
  deliver(frame: string): void {
    if (this.down.ended) return;
    this.up?.enqueue(new TextEncoder().encode(`${frame}\n`));
  }

  /** 拆这一条：只拆它自己（ACP 那一层那条连接关掉，别的连接与这台 App 都不动） */
  async close(): Promise<void> {
    await this.spoken.close();
  }
}

/**
 * 一队文本行（下行那几个帧）：`push` 来一条、`drain` 一条一条取走，`end` 之后取完剩下的就收场。
 *
 * 为什么不直接用 `ReadableStream`：这里的消费方是一个 `async function*`（订阅那一头），而它要的是
 * 「`await` 下一行」这一件事 —— 一个异步队列就是这件事本身，转一手流只会多一层取消语义。
 */
class Lines {
  private readonly waiting: string[] = [];
  private wake: (() => void) | undefined;
  private done = false;

  /** 这一串已经结束：连接收场了，不会再有下一帧 */
  get ended(): boolean {
    return this.done;
  }

  push(line: string): void {
    if (this.done) return;
    this.waiting.push(line);
    this.notify();
  }

  end(): void {
    this.done = true;
    this.notify();
  }

  async *drain(): AsyncIterable<string> {
    for (;;) {
      const next = this.waiting.shift();
      if (next !== undefined) {
        yield next;
        continue;
      }
      if (this.done) return;
      await new Promise<void>((resolved) => {
        this.wake = resolved;
      });
    }
  }

  private notify(): void {
    const wake = this.wake;
    this.wake = undefined;
    wake?.();
  }
}
