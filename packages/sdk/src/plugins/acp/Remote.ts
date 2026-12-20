import type { AcpConnection, AcpStdio } from "./AcpServe.js";

export class Remote implements AcpConnection {
  readonly closed: Promise<void>;

  private readonly down = new Lines();

  private up: ReadableStreamDefaultController<Uint8Array> | undefined;

  private readonly spoken: AcpConnection;
  private readonly text = new TextDecoder();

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

  frames(): AsyncIterable<string> {
    return this.down.drain();
  }

  deliver(frame: string): void {
    if (this.down.ended) return;
    this.up?.enqueue(new TextEncoder().encode(`${frame}\n`));
  }

  async close(): Promise<void> {
    await this.spoken.close();
  }
}

class Lines {
  private readonly waiting: string[] = [];
  private wake: (() => void) | undefined;
  private done = false;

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
