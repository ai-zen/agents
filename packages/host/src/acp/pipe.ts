import { randomUUID } from "node:crypto";
import { createInterface, type Interface } from "node:readline";

import { describe, localHostProblemOf, refused } from "../failure.js";
import { pathsFor, translatorFor } from "@ai-zen/agents-sdk";
import { connectHost, localHostOf } from "@ai-zen/agents-sdk/server-client";

export type AcpPipeOutcome =
  { readonly ok: true } | { readonly ok: false; readonly sentence: string };

export async function pipeAcp(options: {
  readonly dataRoot: string;
  readonly url: string;
}): Promise<AcpPipeOutcome> {
  const paths = pathsFor(options.dataRoot);
  const found = localHostOf(paths);
  if (!found.ok) {
    const problem = localHostProblemOf(found);
    if (problem.kind === "no-token") {
      return refused<AcpPipeOutcome>(
        `Cannot present an app token: "${paths.tokenFile}" holds none`,
      );
    }
    const why =
      problem.kind === "unreadable"
        ? problem.why
        : problem.kind === "dead"
          ? `process ${String(problem.pid)} is not running`
          : `no discovery file at ${paths.hostFile}`;
    return refused<AcpPipeOutcome>(`Cannot connect to the app at ${options.url}: ${why}`);
  }

  let connected: Awaited<ReturnType<typeof connectHost>>;
  try {
    connected = await connectHost(options.url, {
      token: found.token,
      t: translatorFor("en"),
    });
  } catch (cause) {
    return refused<AcpPipeOutcome>(
      `Cannot connect to the app at ${options.url}: ${describe(cause)}`,
    );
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
    return refused<AcpPipeOutcome>(
      `Cannot speak ACP on the app at ${options.url}: ${describe(cause)}`,
    );
  } finally {
    lines?.close();
    await connected.socket.close();
  }
}
