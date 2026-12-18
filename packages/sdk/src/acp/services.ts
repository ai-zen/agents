/**
 * ACP 这一层调的那几格服务：它要用到的每一次读写，按域列在这里。
 *
 * 为什么是「服务」而不是「按过程名调」：ACP 与 tRPC 是两颗并列的出口，它们该调到同一件事的两个入口
 * 都长在域自己身上（`Sessions` / `Workspaces` / `Forms` 那几个方法、`asset/upload.ts` 那两件事）。
 * 让 ACP 去 import 一张过程表（或者某个出口的控制器文件）就是把「调服务」与「调别人的出口」混成一件
 * 事；也不该让这一层拿着整根 `App` —— 它用哪几格写在这里，多要一格得先在类型上说得出来。
 *
 * 这里列的每一格都是域上的既有事实，没有哪一格只为 ACP 存在：`session/new` 与 `session/resume` 用
 * 的 `createIn` / `resume`、`session/prompt` 用的 `pushInto`、读历史用的 `historyOf`，tRPC 那两条过程
 * 调的也是同一份（`session/procedures.ts` 的 handler 只剩一行）。
 *
 * 判据与句子留在服务那一侧：`Sessions.historyOf` 说「库上没有这一行」、`uploadAsset` 说超限的是哪
 * 一张。这一层只负责把那些失败按 ACP 的码折过去（`failures.ts`）。
 */
import type { AssetRow } from "../modules/asset/records.js";
import type { UploadAssetInput } from "../modules/asset/upload.js";
import type { Forms } from "../modules/form/registry.js";
import type { Sessions } from "../modules/session/Sessions.js";
import type { Workspaces } from "../modules/workspace/Workspaces.js";
import type { ConfigModelRow } from "./configOptions.js";

/** 这一份构建的三个版本号：宿主 / SDK / Core（`initialize` 的答复里 `info` 那两格报的就是它） */
export interface Versions {
  readonly host: string;
  readonly sdk: string;
  readonly core: string;
}

/**
 * 这一层会的**每一次**读写，按域分开。`Pick` 那一串名字就是这一层伸手的地方：域上多了一格它不自动
 * 拿得到，要拿得在这里写出来。
 *
 * 为什么 `assets` 那两格不是 `Pick<Assets, …>`：上传与取字节这两件事本身（上限那道门、端点怎么解、
 * 哪一种「不在」）住在 `asset/upload.ts`，`Assets` 是它们用的那一份存储 —— ACP 与 tRPC 调的是那两
 * 件事，不是存储。
 */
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
    | "watch"
  >;
  readonly workspaces: Pick<Workspaces, "list" | "ensure">;
  readonly assets: {
    /** 交一份字节（`asset/upload.ts` 的 `uploadAsset`），交回素材那一行 */
    upload(input: UploadAssetInput): Promise<AssetRow>;
    /** 按 id 取一份字节连 `mime`（`asset/upload.ts` 的 `assetBytesOf`） */
    bytesOf(assetId: string): { mime: string; base64: string };
  };
  readonly forms: Pick<Forms, "answer">;
  /** 文本模型清单（`models/catalog.ts` 的 `listModels`）：`configOptions` 的模型那一格从它来 */
  readonly textModels: () => readonly ConfigModelRow[];
}
