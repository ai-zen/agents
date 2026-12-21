import type { AssetRow } from "../../modules/asset/records.js";
import type { UploadAssetInput } from "../../modules/asset/Assets.js";
import type { Forms } from "../../modules/form/registry.js";
import type { Sessions } from "../../modules/session/Sessions.js";
import type { Workspaces } from "../../modules/workspace/Workspaces.js";
import type { ConfigModelRow } from "./configOptions.js";
import type { Versions } from "../../app/App.js";
import type { Log } from "../../app/ports.js";
import type { Translator } from "../../modules/translator/index.js";

export type { Versions };

export interface AcpServices {
  readonly versions: Versions;
  readonly sessions: Pick<
    Sessions,
    | "createIn"
    | "wake"
    | "pushInto"
    | "resume"
    | "historyOf"
    | "listViews"
    | "viewOf"
    | "watchRows"
    | "rename"
    | "cancel"
    | "close"
    | "delete"
    | "setModel"
    | "updatesOf"
  >;
  readonly workspaces: Pick<Workspaces, "list" | "ensure">;
  readonly assets: {
    upload(input: UploadAssetInput): Promise<AssetRow>;

    bytesOf(assetId: string): { mime: string; base64: string };
  };
  readonly forms: Pick<Forms, "answer">;

  readonly textModels: () => readonly ConfigModelRow[];

  readonly translator: Translator;

  readonly log: Log;
}
