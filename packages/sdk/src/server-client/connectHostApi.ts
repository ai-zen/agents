import { clientErrorOf } from "./errors.js";
import { hostApiOf, type HostApiOf, type HostApiRoutes } from "./hostApi.js";
import { connectHost, hostTransportOf } from "./hostClient.js";
import type { HostClientOptions, HostConnection } from "./hostClient.js";

export interface ConnectedHostApi<Routes extends HostApiRoutes = readonly []> {

  readonly api: HostApiOf<Routes>;

  readonly url: string;

  readonly connection: HostConnection;

  close(): Promise<void>;
}

export async function connectHostApi<Routes extends HostApiRoutes = readonly []>(
  url: string,

  options: HostClientOptions,

  routes?: Routes,
): Promise<ConnectedHostApi<Routes>> {
  let connection: HostConnection;
  try {
    connection = await connectHost(url, options);
  } catch (cause) {
    throw clientErrorOf(cause);
  }
  const transport = hostTransportOf(connection);
  const api = hostApiOf({
    query: (name, input) => folded(transport.query(name, input)),
    mutate: (name, input) => folded(transport.mutate(name, input)),
    subscribe: async (name, input, onFrame, onEnd) => {
      try {
        return await transport.subscribe(name, input, onFrame, (end) => onEnd?.(foldedEnd(end)));
      } catch (cause) {
        throw clientErrorOf(cause);
      }
    },
  }, routes);
  return { api, url, connection, close: () => connection.close() };
}

async function folded(answer: Promise<unknown>): Promise<unknown> {
  try {
    return await answer;
  } catch (cause) {
    throw clientErrorOf(cause);
  }
}

function foldedEnd(end: unknown): unknown {
  if (typeof end !== "object" || end === null) return end;
  const outcome = end as { kind?: unknown; cause?: unknown };
  if (outcome.kind !== "lost") return end;
  return { kind: "lost", cause: clientErrorOf(outcome.cause) };
}
