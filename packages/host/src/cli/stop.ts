import { pathsFor, translatorFor } from "@ai-zen/agents-sdk";
import { connectHost, localToken, runningHost } from "@ai-zen/agents-sdk/server-client";
import { writeStderr } from "@ai-zen/agents-relay";

export async function runStop(dataRoot: string): Promise<number> {
  const paths = pathsFor(dataRoot);
  const running = await runningHost(paths, { t: translatorFor("en") });
  if (running === undefined) {
    writeStderr(`no app is running on this data root (${dataRoot}): nothing to stop`);
    return 0;
  }
  const token = localToken(paths.tokenFile);
  if (token === "") {
    writeStderr(`Cannot present an app token: "${paths.tokenFile}" holds none`);
    return 1;
  }
  const connected = await connectHost(running.url, {
    token,
    t: translatorFor("en"),
  });
  try {
    await connected.client.host.shutdown.mutate();
  } finally {
    await connected.socket.close();
  }
  writeStderr(`stopped the app at ${running.url} (pid ${running.pid})`);
  return 0;
}
