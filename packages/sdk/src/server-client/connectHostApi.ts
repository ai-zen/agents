import { hostApiOf, type HostApiOf, type HostApiRoutes } from "./hostApi.js";
import { connectHost } from "./hostClient.js";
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
  const connection = await connectHost(url, options);
  return { api: hostApiOf(connection, routes), url, connection, close: () => connection.close() };
}
