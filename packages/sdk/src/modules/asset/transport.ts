/**
 * 素材出网：发请求之前那一拍，把历史里的本机素材块按这一段会话**此刻**的模型重建成出网形状。
 *
 * 历史与库里永远只存「哪一份素材」（`{ type: "image", assetId, mimeType?, width?, height?, label? }`）：
 * 同一张图被两段会话引用时磁盘上只有一份，重发同一段历史时请求体也逐字节相同。尺寸与名字是给界面
 * 排版用的两格，而这一趟出来的段只有 `image_url` / `file` / 一句说明三种，一个本地格都不带 ——
 * 重建就是白名单（`TRD.md` §7：内部的本地字段一个都不出去）。出网那一份是**另一个对象**，每次请求
 * 现造 —— 它只活在这一趟请求里，绝不写回历史。
 *
 * ## 为什么落在 `onInnerLoopStart`
 *
 * 内核把这一次要发的请求体做成副本交给钩子（`Agent.buildInnerLoopContext`：消息浅拷、段数组另拷
 * 一份），并写明「钩子可以直接修改它（包括其中的 `messages`）」。这就是这一片唯一要消费的能力：
 * 改出口那一个对象，历史一个字不动。内核没有第二个钩子拿得到可改的 `request.messages`
 *（`request-ready` 只是事件，没有钩子）。
 *
 * 这一件事在旧版里是 `agent-plugins/AssetTransportPlugin.ts`（同一个钩子：那里同样允许改这一次的
 * 请求体，它异步是因为它要读盘、要上传；这一版两条都不需要，见下面「字节从根上现取」）。
 *
 * ## 认得出哪一段是素材引用，用的是内核原样的段类型
 *
 * 旧版的内容段上挂着一个本地标记 `__asset_id`，而出网那一份经过 `formatHistory()` 的字段白名单之后
 * 那个键就没了 —— 于是它得靠「下标一对一」把出网的消息配回 `agent.messages` 里的那一条。
 * 这一版不需要配：内核的 `ImageUrlContentSection` / `AssetImageSection` 是两个不同的段类型，
 * 副本里的段对象与历史里是同一批对象，`type === "image"` 一问就认得出（`wireContent` 对它是原样
 * 透传的，这正是这一片要补的那一半）。
 *
 * ## 四种情形（旧版 `AssetTransportPlugin.transport` 的同一张表）
 *
 * | 这一段 | 发出去的样子 |
 * |---|---|
 * | 模型能收图（`declaration.input` 含 `image`） | `image_url` + base64 data URL，字节逐字节来自素材域 |
 * | 模型收不了图 | 一段文字说明（不是静默丢掉：模型得知道这里本来有张图） |
 * | 素材行已不在 / 字节不在（被回收了、从没落地） | 一段文字说明，请求照发 |
 *
 * 这个插件**永远不返回判决**：`onInnerLoopStart` 是能拒的钩子，拒了等于整次请求不发，而这里要的
 * 是「一段发不出去就换成一句话说明，别的段与这条消息本身照发」。
 *
 * ## 字节从根上现取
 *
 * 只有 `app.assets` 一个口，且每一次请求现问（`get` 取行、`bytesOf` 取字节）：素材域是根上的财产，
 * 一份字节在最长的一段会话里也可能中途被回收。选项里存的是域本身，不是字节 —— 存一份字节快照，
 * 就等于每次请求发出去的都是「构造那一刻的那张图」。`Assets.bytesOf` 是同步的（内存优先，
 * 没装进内存时按内容摘要取一次），所以这个钩子不必是异步的：出网那条路上没有 IO 要等。
 *
 * ## `file_id` 那一支
 *
 * 每一段先查那张表（`Assets.fileIdOf`，`§7` 那两份内存状态之一，按 `(资产, 端点)`）：查到就发
 * `{ type: "file", file_id }`，没有就退回 base64。`TRD.md §7` 明写要这两条并列，所以两条都在。
 *
 * **这一片只查表、不传也不补传**：结论是**产生 assetId 那一步**写的（`Assets.put`：字节就在手上，
 * 当前端点认 Files API 就当场传一次，拿到 `fileId` 写内存与库两行）——那个「当前端点」在这一片里
 * 只是 `agent.model.endpointId`，产出的那几处各自递进去。唤醒也只把已有的结论载进内存
 * （`Assets.remember`），**不补传**。于是换一台端点（那一对没记过）就是查不到 → base64：`§7` 那句
 * 「不补传」按这个意思守，它与需求（见 `CONFORMANCE.md` 第五节之二第 12 条）不矛盾的是这一半。
 *
 * 两个不变量因此保住：**查表是同步的**（出网路上一次 IO 都没有，也不发任何请求），以及**没有
 * `file_id` 也发得出**（支持 Files API 的端点同样收 base64）。
 */
import type { AgentNS, AgentHooks, InnerLoopContext } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";

/**
 * 出网要的那一格：素材域。
 *
 * 只挑这一格而不是整个根：这一片只读字节与行，别的域一概不碰（`Pick<App, ...>` 同时是「根上有没有
 * 这一格」的判据，与别的模块同一个写法）。
 */
export type AssetTransportDeps = Pick<App, "assets">;

/**
 * 一段会话该挂的那一份插件。
 *
 * 挂在 `agent.use` 上、与别的插件并列；每次请求现读两件事 —— 这一段会话此刻的模型（`ctx.agent.model`
 * 换模型之后 `Sessions.setModel` 就地换掉它，不重建执行体），以及素材域里此刻那一份字节。
 */
export function assetTransportHooks(deps: AssetTransportDeps): AgentHooks {
  return {
    onInnerLoopStart({ agent, request }: InnerLoopContext): void {
      // 「这台模型收不收图」的判据只有一份：模型自己声明的那一格（内核的 `ModelDeclaration.input`）。
      // 旧版要从配置里现算（`acceptsImages(declarationOf(model, endpoint))`）是因为它手上只有模型
      // 的 id；这一版手里就是那一台模型实例，现读它，换模型之后下一轮自动是新的
      const acceptsImages = agent.model.declaration.input.includes("image");
      // 同一次请求里同一份素材可能被几条消息指到：编码只做一次（旧版那张 `<assetId>@<endpointId>`
      // 的记录表负责的是「不重复上传」，这里是「不重复编码」，理由同一个 —— 一次请求里同一份字节
      // 只该有一个出网形状）
      const encoded = new Map<string, string>();
      // 这一台端点上如果这份素材已经有 `file_id`，出网就发那个 id 而不是整份字节。那一格是**产出
      // 那一刻**写下的（`Assets.put`，端点认 Files API 时传了一次）或唤醒时载回来的（`Assets.remember`）；
      // 没记过就是 `undefined`，下面走 base64
      const endpointId = agent.model.endpointId;

      for (const message of request.messages) {
        const blocks = message.content;
        // 一句话的正文（历史里最常见的那一种）里没有素材可换
        if (!Array.isArray(blocks)) continue;
        // 这一段素材都没有：这一条一个字都不动（连段数组都不换，请求体因此与上一次逐字节相同）
        if (!blocks.some((block) => block.type === "image")) continue;

        // 段数组另拷一份再改：入口那一份数组属于这一次请求，但里面那几段仍是历史里那几个对象，
        // 就地改它们等于改了记忆（`buildInnerLoopContext` 只拷了数组那一层）
        const outgoing = [...blocks];
        for (let at = 0; at < outgoing.length; at += 1) {
          const block = outgoing[at]!;
          if (block.type !== "image") continue;
          outgoing[at] = wireSectionOf(deps, block, acceptsImages, encoded, endpointId);
        }
        message.content = outgoing;
      }
    },
  };
}

/**
 * 一段本机素材块 → 这一次能发出去的那一段。
 *
 * 三条路都不抛：这里抛出去会打断整次请求（钩子里的异常按拒绝处理），而这一段要的是「发不出去的
 * 那一份换成一句说得清的话，请求照发」。所以每一次失败都产出一个 `text` 段，句子说清是哪一份、
 * 为什么没发出去 —— 让模型看见「这里本来有张图」比让它对着一件事后查不出的缺口作答要好。
 */
function wireSectionOf(
  deps: AssetTransportDeps,
  block: AgentNS.AssetImageSection,
  acceptsImages: boolean,
  encoded: Map<string, string>,
  endpointId: string | undefined,
): AgentNS.MessageContentSection {
  // 行在而字节不在是可能的（回收、从没落地）：两者都按「这一份发不出去」说，句子分开是因为
  // 下一步不一样 —— 行没了是「这一份素材已经不在」，字节不在是「这一台宿主上没有它的字节」
  const row = deps.assets.get(block.assetId);
  if (row === undefined) {
    return note(`Attachment ${block.assetId} is gone (it may have been deleted)`);
  }
  const bytes = deps.assets.bytesOf(block.assetId);
  if (bytes === undefined) {
    return note(
      `Attachment ${row.name ?? block.assetId} is gone: this host has no bytes for it (it may have been deleted)`,
    );
  }

  // 模型看不见图：不静默丢掉，也不硬发 `image_url`（非视觉模型收到它可能直接 4xx）
  if (!acceptsImages) {
    return note(
      `Attachment ${row.name ?? block.assetId} was not sent: the current model does not support image input ` +
        `(use a vision-capable model to view it)`,
    );
  }

  // 这一台端点上已经有 `file_id`：发那个 id（省请求体，端点也更快）。查表是纯内存、同步的
  //（结论写在产生素材那一刻，见 `Assets.put`），出网这条路上因此一次 IO 都没有
  if (endpointId !== undefined) {
    const fileId = deps.assets.fileIdOf(block.assetId, endpointId);
    if (fileId !== undefined) return { type: "file", file_id: fileId };
  }

  // 段上带的那一格优先：`view_image` 与 MCP 交回的块都带着它，行上那一格是同一份事实的兜底
  const mime = block.mimeType ?? row.mime;
  const cached = encoded.get(block.assetId);
  const url = cached ?? `data:${mime};base64,${Buffer.from(bytes).toString("base64")}`;
  if (cached === undefined) encoded.set(block.assetId, url);
  return { type: "image_url", image_url: { url } };
}

/** 一句说给模型的话（这一段的替身） */
function note(text: string): AgentNS.MessageContentSection {
  return { type: "text", text };
}
