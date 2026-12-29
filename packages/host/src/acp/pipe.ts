import { randomUUID } from "node:crypto";
import { createInterface, type Interface } from "node:readline";

import { pathsFor, translatorFor } from "@ai-zen/agents-sdk";
import { connectHost, localHostOf } from "@ai-zen/agents-sdk/server-client";

export type AcpPipeOutcome =
  { readonly ok: true } | { readonly ok: false; readonly sentence: string };

function refused(sentence: string): AcpPipeOutcome {
  return { ok: false, sentence };
}

function describe(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

export async function pipeAcp(options: {
  readonly dataRoot: string;
  readonly url: string;
}): Promise<AcpPipeOutcome> {
  const paths = pathsFor(options.dataRoot);
  const found = localHostOf(paths);
  if (!found.ok) {
    if (found.problem === "no-token") {
      return refused(`Cannot present an app token: "${paths.tokenFile}" holds none`);
    }
    const why =
      found.problem === "unreadable"
        ? describe(found.cause)
        : found.problem === "dead"
          ? `process ${String(found.info.pid)} is not running`
          : `no discovery file at ${paths.hostFile}`;
    return refused(`Cannot connect to the app at ${options.url}: ${why}`);
  }

  let connected: Awaited<ReturnType<typeof connectHost>>;
  try {
    connected = await connectHost(options.url, {
      token: found.token,
      t: translatorFor("en"),
    });
  } catch (cause) {
    return refused(`Cannot connect to the app at ${options.url}: ${describe(cause)}`);
  }

  const connection_id = randomUUID();

  let lines: Interface | undefined;
  try {
    let subscribed: () => void = () => {};
    const streamFailures: unknown[] = [];
    const attached = new Promise<void>((resolve) => {
      subscribed = resolve;
    });
    const subscription = connected.client.acp.attach.subscribe(
      { connection_id },
      {
        onStarted: () => subscribed(),
        onData: (frame) => {
          process.stdout.write(`${frame.frame}\n`);
        },
        onComplete: () => {
          subscribed();
          lines?.close();
        },
        onError: (cause) => {
          streamFailures.push(cause);
          subscribed();
          lines?.close();
        },
      },
    );

    await attached;
    if (streamFailures.length > 0) throw streamFailures[0];

    lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
    try {
      for await (const line of lines) {
        if (line === "") continue;
        await connected.client.acp.frame.mutate({ connection_id, frame: line });
      }
    } finally {
      subscription.unsubscribe();
    }
    if (streamFailures.length > 0) throw streamFailures[0];
    return { ok: true };
  } catch (cause) {
    return refused(`Cannot speak ACP on the app at ${options.url}: ${describe(cause)}`);
  } finally {
    lines?.close();
    await connected.socket.close();
  }
}
