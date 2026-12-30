#!/usr/bin/env node
import {
  AcpPlugin,
  App,
  AsyncTasksPlugin,
  AutoRefreshPlugin,
  BuiltinToolsPlugin,
  CrashPlugin,
  GuardPlugin,
  HandoffPlugin,
  McpPlugin,
  PeerSessionsPlugin,
  ScanGuardPlugin,
  SchedulesPlugin,
  SkillsPlugin,
  TrpcPlugin,
  UnknownToolHintPlugin,
  UpgradesPlugin,
  UserPluginsPlugin,
  UserToolsPlugin,
} from "@ai-zen/agents-sdk";
import { runHostCli } from "./cli.js";

/** 可选插件：预装的那十一域与存储（`builtinPlugins()`）由 App 默认带上，这里只列要显式 `app.use` 的。 */
const PRODUCT_PLUGINS = [
  new BuiltinToolsPlugin(),

  new AsyncTasksPlugin(),
  new UserToolsPlugin(),
  new SkillsPlugin(),

  new McpPlugin(),
  new PeerSessionsPlugin(),
  new SchedulesPlugin(),
  new HandoffPlugin(),
  new GuardPlugin(),
  new ScanGuardPlugin(),
  new UnknownToolHintPlugin(),
  new CrashPlugin(),

  new AutoRefreshPlugin(),
] as const;

process.exitCode = await runHostCli(process.argv.slice(2), {
  assemble: ({ paths, versions, launcher, host, port, relay, requestExit, requestShutdown }) => {
    const app = new App({ paths, versions, launcher });

    for (const plugin of PRODUCT_PLUGINS) app.use(plugin);

    app.use(new AcpPlugin());

    app.use(new TrpcPlugin({ host, port, relay, requestShutdown }));
    app.use(new UpgradesPlugin({ requestExit }));

    // 排在最后：数据根里的用户插件可能 `requires` 前面那些插件，装的时候它们必须已经就位。
    app.use(new UserPluginsPlugin());
    return { app };
  },
});
