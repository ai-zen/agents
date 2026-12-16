import { describe, expect, it } from "vitest";

import {
  attachUrlOf,
  clientUrlOf,
  controlUrlOf,
  decodeFrame,
  hostIdOfClientPath,
  hostIdSchema,
  parseControlMessage,
} from "./protocol.js";

describe("中转控制报文", () => {
  it("四种消息里控制面那三种认得出来，多一格的写法被拒（非法 hostId）", () => {
    expect(parseControlMessage({ type: "hello", hostId: "host-a", hostVersion: "0.2.0" })).toEqual({
      type: "hello",
      hostId: "host-a",
      hostVersion: "0.2.0",
    });
    expect(parseControlMessage({ type: "registered", hostId: "host-a", replaced: false })).toEqual({
      type: "registered",
      hostId: "host-a",
      replaced: false,
    });
    expect(parseControlMessage({ type: "attach", attachId: "0123456789abcdefghijk" })).toEqual({
      type: "attach",
      attachId: "0123456789abcdefghijk",
    });
    // hostId 不合法（空串 / 带斜杠 / 太长）
    expect(parseControlMessage({ type: "hello", hostId: "", hostVersion: "1" })).toBeUndefined();
    expect(parseControlMessage({ type: "hello", hostId: "a/b", hostVersion: "1" })).toBeUndefined();
    expect(parseControlMessage({ type: "hello", hostId: "a".repeat(65), hostVersion: "1" })).toBeUndefined();
    // 未知 type、attachId 太短、根本不是对象
    expect(parseControlMessage({ type: "bye" })).toBeUndefined();
    expect(parseControlMessage({ type: "attach", attachId: "short" })).toBeUndefined();
    expect(parseControlMessage("hello")).toBeUndefined();
    expect(parseControlMessage(null)).toBeUndefined();
  });

  it("一帧数据解不成 JSON 时是 undefined，不是抛", () => {
    expect(decodeFrame('{"type":"hello"}')).toEqual({ type: "hello" });
    expect(decodeFrame("not json")).toBeUndefined();
    expect(decodeFrame(Buffer.from("{oops"))).toBeUndefined();
  });

  it("路径拼得出来、拆得回来（`/h/<hostId>` 只认合法 id）", () => {
    expect(controlUrlOf("wss://relay.example.com")).toBe("wss://relay.example.com/c");
    expect(attachUrlOf("wss://relay.example.com/ai-zen")).toBe("wss://relay.example.com/ai-zen/a");
    expect(clientUrlOf("wss://relay.example.com", "host-a")).toBe("wss://relay.example.com/h/host-a");
    expect(hostIdOfClientPath("/h/host-a")).toBe("host-a");
    expect(hostIdOfClientPath("/h/")).toBeUndefined();
    expect(hostIdOfClientPath("/h/a/b")).toBeUndefined();
    expect(hostIdOfClientPath("/c")).toBeUndefined();
    expect(hostIdSchema.safeParse("host-a").success).toBe(true);
    expect(hostIdSchema.safeParse("-").success).toBe(true);
  });
});
