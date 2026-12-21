import {
  AcpPlugin,
  App,
  AsyncTasksPlugin,
  AutoRefreshPlugin,
  BuiltinToolsPlugin,
  CrashPlugin,
  FileBlobs,
  GuardPlugin,
  HandoffPlugin,
  McpPlugin,
  PeerSessionsPlugin,
  ScanGuardPlugin,
  SkillsPlugin,
  SqliteStore,
  TrpcPlugin,
  UnknownToolHintPlugin,
  UpgradesPlugin,
  UserToolsPlugin,
} from "@ai-zen/agents-sdk";
import { runHostCli } from "./cli.js";

const PRODUCT_PLUGINS = [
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
    const store = new SqliteStore(paths.databaseFile);
    const app = new App({
      store,
      blobs: new FileBlobs(paths.blobDir),
      paths,
      versions,
      launcher,
    });

    for (const plugin of PRODUCT_PLUGINS) app.use(plugin);

    app.use(new AcpPlugin());

    app.use(new TrpcPlugin({ host, port, relay, requestShutdown }));
    app.use(new UpgradesPlugin({ requestExit }));
    return { app, closeStore: () => store.close() };
  },
});
