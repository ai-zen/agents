/**
 * `session/prompt` 的内容块折成宿主那一条投递的 `content`：整句全是文字时仍是一句话（与收图之前
 * 逐字相同），夹了图就是一组内容段，段的次序照客户端给的次序。
 *
 * 为什么这几条得钉住：折错一个字（次序捣了、图的 `data` 当文字发了、拒的时候不说是哪一种块）都是
 * 线上才看得出来的事 —— 这一侧收下并答「已收下」，用户那边只能从回话里看出不对。上传失败那一条
 * 尤其：吞掉退回成「只发文字」看起来像成功了，其实把用户贴的那张图默默扔了。
 */
import { RequestError } from "@agentclientprotocol/sdk/experimental/v2";
import { describe, expect, it } from "vitest";

import type { AgentNS } from "@ai-zen/agents-core";

import { MAX_ASSET_BYTES } from "../modules/asset/limits.js";
import { HostFailure } from "../server-client/failures.js";
import { promptText, type UploadImage } from "./promptText.js";

/** 假的那一口上传：按顺序把每一张图记下来，交回一段本机图片块（`imageSectionOf` 那一份形状） */
function uploader(): {
  asked: { base64: string; mime: string }[];
  upload: UploadImage;
} {
  const asked: { base64: string; mime: string }[] = [];
  return {
    asked,
    upload: async ({ base64, mime }) => {
      asked.push({ base64, mime });
      return {
        type: "image",
        assetId: `asset-${asked.length}`,
        mimeType: mime,
        width: 8,
        height: 6,
      };
    },
  };
}

/** 一张图那一块：几格与 ACP 的 `ImageContent` 同形 */
function imageBlock(base64 = "iVBORw0KGgo=", mimeType = "image/png"): Record<string, unknown> {
  return { type: "image", data: base64, mimeType };
}

/** 这一条本该被拒：交回那条失败（顺带确认它是入参不成立那一档） */
async function rejectOf(prompt: readonly unknown[], upload: UploadImage): Promise<RequestError> {
  try {
    await promptText(prompt, upload);
  } catch (cause) {
    expect(cause).toBeInstanceOf(RequestError);
    expect((cause as RequestError).code).toBe(-32602);
    return cause as RequestError;
  }
  throw new Error("这一条 prompt 本该被拒，却收下了");
}

describe("整句全是文字：与收图之前逐字相同", () => {
  it("相邻的文字块直接相连，resource_link 各自占一行", async () => {
    const { upload, asked } = uploader();
    const folded = await promptText(
      [
        { type: "text", text: "看这个：" },
        { type: "text", text: "第一行" },
        { type: "resource_link", uri: "https://example.test/a.md", name: "a.md" },
        { type: "text", text: "完" },
      ],
      upload,
    );
    expect(folded).toBe("看这个：第一行\na.md (https://example.test/a.md)\n完");
    // 一句话里没有图，那一口上传一次都不该动
    expect(asked).toEqual([]);
  });

  it("一句空话交回空串那一档照旧被拒", async () => {
    const { upload } = uploader();
    const cause = await rejectOf([{ type: "text", text: "" }], upload);
    expect(cause.message).toContain("carries no text at all");
  });

  it("一个字都不给的 prompt 照旧被拒", async () => {
    const { upload } = uploader();
    const cause = await rejectOf([], upload);
    expect(cause.message).toContain("carries no text at all");
  });
});

describe("夹了图：交回一组内容段，段的次序照客户端给的次序", () => {
  it("文字加图：一段文字后面接那一段图片块", async () => {
    const { upload, asked } = uploader();
    const folded = await promptText(
      [{ type: "text", text: "这张里有什么？" }, imageBlock()],
      upload,
    );

    expect(asked).toEqual([{ base64: "iVBORw0KGgo=", mime: "image/png" }]);
    expect(folded).toEqual([
      { type: "text", text: "这张里有什么？" },
      { type: "image", assetId: "asset-1", mimeType: "image/png", width: 8, height: 6 },
    ]);
    // 这一组内容段就是宿主 `session.push` 的 `content` 收的那一种（`AgentNS.MessageContentSection[]`）
    const sections: AgentNS.MessageContentSection[] | undefined = Array.isArray(folded)
      ? folded
      : undefined;
    expect(sections).toHaveLength(2);
  });

  it("文字、资源链接、图、文字混排：四样按原次序落地", async () => {
    const { upload } = uploader();
    const folded = await promptText(
      [
        { type: "text", text: "甲" },
        { type: "resource_link", uri: "https://example.test/a.md", name: "a.md" },
        imageBlock(),
        { type: "text", text: "乙" },
      ],
      upload,
    );

    expect(folded).toEqual([
      { type: "text", text: "甲\na.md (https://example.test/a.md)" },
      { type: "image", assetId: "asset-1", mimeType: "image/png", width: 8, height: 6 },
      { type: "text", text: "乙" },
    ]);
  });

  it("两张图连着：各自一段，assetId 各是各的", async () => {
    const { upload, asked } = uploader();
    const folded = await promptText(
      [imageBlock("YWFh", "image/png"), imageBlock("YmJi", "image/jpeg")],
      upload,
    );

    expect(asked).toEqual([
      { base64: "YWFh", mime: "image/png" },
      { base64: "YmJi", mime: "image/jpeg" },
    ]);
    expect(folded).toEqual([
      { type: "image", assetId: "asset-1", mimeType: "image/png", width: 8, height: 6 },
      { type: "image", assetId: "asset-2", mimeType: "image/jpeg", width: 8, height: 6 },
    ]);
  });

  it("图在头里、文字在后：先图后字", async () => {
    const { upload } = uploader();
    const folded = await promptText([imageBlock(), { type: "text", text: "收尾" }], upload);

    expect(folded).toEqual([
      { type: "image", assetId: "asset-1", mimeType: "image/png", width: 8, height: 6 },
      { type: "text", text: "收尾" },
    ]);
  });
});

describe("仍然拒的几样：句子说清是哪一种块", () => {
  it("audio：内核里没有音频那一段", async () => {
    const { upload, asked } = uploader();
    const cause = await rejectOf([{ type: "audio", data: "YWFh", mimeType: "audio/wav" }], upload);
    expect(cause.message).toContain("no audio content");
    expect(cause.message).toContain('"audio"');
    expect(asked).toEqual([]);
  });

  it("resource：内嵌资源不在这一层收的那几样里", async () => {
    const { upload } = uploader();
    const cause = await rejectOf(
      [{ type: "resource", resource: { uri: "file:///a", text: "甲" } }],
      upload,
    );
    expect(cause.message).toContain("no embedded resources");
    expect(cause.message).toContain('"resource"');
  });

  it("认不得的块：句子里点得出它是什么", async () => {
    const { upload } = uploader();
    const cause = await rejectOf([{ type: "hologram", data: "…" }], upload);
    expect(cause.message).toContain('not "hologram"');
  });

  it("图块上没有 data / 没有 mimeType：拒得出来，也不上传", async () => {
    const { upload, asked } = uploader();
    expect((await rejectOf([{ type: "image", mimeType: "image/png" }], upload)).message).toContain(
      "no data",
    );
    expect((await rejectOf([{ type: "image", data: "iVBORw0KGgo=" }], upload)).message).toContain(
      "no mimeType",
    );
    expect(asked).toEqual([]);
  });

  it("字节超过 4MB：-32602 带上两个数，一次上传都不走", async () => {
    const { upload, asked } = uploader();
    const tooBig = Buffer.alloc(MAX_ASSET_BYTES + 1).toString("base64");
    const cause = await rejectOf([imageBlock(tooBig)], upload);
    expect(cause.message).toContain(String(MAX_ASSET_BYTES + 1));
    expect(cause.message).toContain(String(MAX_ASSET_BYTES));
    expect(asked).toEqual([]);
  });
});

describe("图落不了域：这一条 prompt 就失败，不退回成「只发文字」", () => {
  it("素材域拒了：那一条失败原样上抛，一个字都没折出去", async () => {
    const refused = new HostFailure(
      "invalid-params",
      "asset-too-large",
      "一张最多 4194304 字节（4MB）",
      {
        max: MAX_ASSET_BYTES,
      },
    );
    const failing: UploadImage = async () => {
      throw refused;
    };

    const outcome = await promptText([{ type: "text", text: "看图" }, imageBlock()], failing).then(
      (folded) => folded,
      (cause: unknown) => cause,
    );

    expect(outcome).toBe(refused);
    // 不是那句话：吞掉这一条就等于把用户贴的图默默扔了
    expect(typeof outcome).toBe("object");
  });

  it("第二张图上失败：前面那一张也已经落过域，整条仍不交回只含文字的答案", async () => {
    const asked: string[] = [];
    const upload: UploadImage = async ({ base64 }) => {
      asked.push(base64);
      if (asked.length === 2) throw new HostFailure("internal", "host-down", "宿主这一条没成", {});
      return { type: "image", assetId: "asset-1", mimeType: "image/png" };
    };

    const outcome = await promptText([imageBlock("YWFh"), imageBlock("YmJi")], upload).then(
      (folded) => folded,
      (cause: unknown) => cause,
    );

    expect(asked).toEqual(["YWFh", "YmJi"]);
    expect(outcome).toBeInstanceOf(HostFailure);
  });
});
