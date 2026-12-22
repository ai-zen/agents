import type { Plugin } from "./app/Plugin.js";
import { AssetPlugin } from "./plugins/asset/index.js";
import { ConfigPlugin } from "./plugins/config/index.js";
import { CredentialsPlugin } from "./plugins/credentials/index.js";
import { DefinitionsPlugin } from "./plugins/definitions/index.js";
import { FileBlobsPlugin } from "./plugins/file-blobs/index.js";
import { FormPlugin } from "./plugins/form/index.js";
import { ModelsPlugin } from "./plugins/models/index.js";
import { NoticePlugin } from "./plugins/notice/index.js";
import { SearchPlugin } from "./plugins/search/index.js";
import { SessionPlugin } from "./plugins/session/index.js";
import { SettingsPlugin } from "./plugins/settings/index.js";
import { SqliteStorePlugin } from "./plugins/sqlite-store/index.js";
import { WorkspacePlugin } from "./plugins/workspace/index.js";

export function builtinPlugins(): Plugin[] {
  return [
    new SqliteStorePlugin(),
    new FileBlobsPlugin(),
    new SettingsPlugin(),
    new ConfigPlugin(),
    new DefinitionsPlugin(),
    new SearchPlugin(),
    new CredentialsPlugin(),
    new AssetPlugin(),
    new FormPlugin(),
    new ModelsPlugin(),
    new NoticePlugin(),
    new SessionPlugin(),
    new WorkspacePlugin(),
  ];
}
