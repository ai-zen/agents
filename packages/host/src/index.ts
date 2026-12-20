import {
  App,
  FileBlobs,
  SqliteStore,
  asyncTasks,
  autoRefresh,
  builtinTools,
  crash,
  factoryDocuments,
  handoff,
  guard,
  mcp,
  peerSessions,
  scanGuard,
  skills,
  unknownToolHint,
  userTools,
  coreIds,
  globalFetch,
  stderrLog,
  systemClock,
  trpcServe,
  upgrades,
  wsServe,
} from "@ai-zen/agents-sdk";
import { acpExit } from "@ai-zen/agents-sdk/acp";
import { runHostCli } from "./cli.js";

const PRODUCT_PLUGINS = [
  builtinTools,

  asyncTasks,
  userTools,
  skills,

  mcp,
  peerSessions,
  handoff,
  guard,
  scanGuard,
  unknownToolHint,
  crash,

  autoRefresh,
] as const;

process.exitCode = await runHostCli(process.argv.slice(2), {

  assemble: ({ paths, versions, launcher, host, port, relay, requestExit, requestShutdown }) => {
    const store = new SqliteStore(paths.databaseFile);
    const app = new App({
      store,
      blobs: new FileBlobs(paths.blobDir),
      paths,
      seed: factoryDocuments(),
      versions,
      launcher,
      clock: systemClock,
      ids: coreIds,
      log: stderrLog,
      fetch: globalFetch,
      serve: wsServe(),
    });

    for (const plugin of PRODUCT_PLUGINS) app.install(plugin);

    app.install(acpExit());

    app.install(trpcServe({ host, port, relay, requestShutdown }));
    app.install(upgrades({ requestExit }));
    return { app, closeStore: () => store.close() };
  },
});
