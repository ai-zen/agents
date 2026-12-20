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

  let lines: Interface | undefined;
  try {

    const stream = await connected.api["acp.attach"].subscribe(
      { connectionId },
      (frame) => {
        process.stdout.write(`${frame.frame}\n`);
      },
      () => {
        lines?.close();
      },
    );

    await stream.settled;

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
