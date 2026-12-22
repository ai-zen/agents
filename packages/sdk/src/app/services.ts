import type { App } from "./App.js";
import { HostError } from "./errors.js";

// images 不在其中：它是配置生成的视图，不是插件装上的服务。
export const SERVICE_NAMES = [
  "store",
  "blobs",
  "assets",
  "settings",
  "config",
  "definitions",
  "forms",
  "models",
  "notices",
  "sessions",
  "workspaces",
  "credentials",
  "search",
  "handoff",
  "guard",
  "mcp",
  "upgrades",
  "acp",
  "trpc",
  "tasks",
] as const;

export type ServiceName = (typeof SERVICE_NAMES)[number];

export class MissingServiceError extends Error {
  constructor(
    readonly service: ServiceName,
    message: string,
  ) {
    super(message);
    this.name = "MissingServiceError";
  }
}

export function serviceOf<K extends ServiceName>(
  app: Pick<App, K | "translator">,
  name: K,
): NonNullable<App[K]> {
  let service: App[K] | undefined;
  try {
    service = app[name];
  } catch (cause) {
    if (!(cause instanceof MissingServiceError)) throw cause;
  }
  if (service === undefined) {
    throw new HostError(
      `${name}-missing`,
      app.translator.t("根上没有 app.{name}：该服务未安装，无法获取它", { name }),
    );
  }
  return service as NonNullable<App[K]>;
}
