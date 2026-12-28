import type { AssetRow } from "../asset/records.js";
import type { UploadAssetInput } from "../asset/Assets.js";
import type { Forms } from "../form/registry.js";
import type { Sessions } from "../session/Sessions.js";
import type { Workspaces } from "../workspace/Workspaces.js";
import type { ConfigModelRow } from "./configOptions.js";
import type { Versions } from "../../app/App.js";
import type { Log } from "../../app/ports.js";
import type { Translator } from "../../app/translator/index.js";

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

    bytesOf(asset_id: string): Promise<{ mime: string; base64: string }>;
  };
  readonly forms: Pick<Forms, "answer">;

  readonly text_models: () => readonly ConfigModelRow[];

  readonly translator: Translator;

  readonly log: Log;
}
