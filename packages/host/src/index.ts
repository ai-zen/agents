import {
  AcpPlugin,
  App,
  AsyncTasksPlugin,
  AutoRefreshPlugin,
  BuiltinToolsPlugin,
  ConfigPlugin,
  CrashPlugin,
  CredentialsPlugin,
  DefinitionsPlugin,
  FileBlobsPlugin,
  GuardPlugin,
  HandoffPlugin,
  McpPlugin,
  PeerSessionsPlugin,
  ScanGuardPlugin,
  SearchPlugin,
  SettingsPlugin,
  SkillsPlugin,
  SqliteStorePlugin,
  TrpcPlugin,
  UnknownToolHintPlugin,
  UpgradesPlugin,
  UserToolsPlugin,
} from "@ai-zen/agents-sdk";
import { runHostCli } from "./cli.js";

const PRODUCT_PLUGINS = [
  new SqliteStorePlugin(),
  new FileBlobsPlugin(),
  new SettingsPlugin(),
  new ConfigPlugin(),
  new DefinitionsPlugin(),
  new SearchPlugin(),
  new CredentialsPlugin(),
  new BuiltinToolsPlugin(),

  new AsyncTasksPlugin(),
  new UserToolsPlugin(),
  new SkillsPlugin(),

  new McpPlugin(),
  new PeerSessionsPlugin(),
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
    return { app };
  },
});
