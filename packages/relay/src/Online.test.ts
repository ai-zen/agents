import type { WebSocket } from "ws";
import { describe, expect, it } from "vitest";

import { Online } from "./Online.js";

/** 这一份只验记账：socket 用空壳顶，`Online` 只拿它们当身份（从不碰开关） */
function socket(name: string): WebSocket {
  return { name } as unknown as WebSocket;
}

describe("中转的内存在线表", () => {
  it("同 hostId 再登记一次是顶号：旧那一条连同它 epoch 的待配对一起交回来，新连接拿新 epoch", () => {
    const online = new Online();
    const oldControl = socket("old-control");
    const oldClient = socket("old-client");
    const first = online.register("host-a", oldControl);
    online.addPending({
      attachId: "attach-old-0000000000",
      hostId: "host-a",
      epoch: first.slot.epoch,
      client: oldClient,
      expiresAt: 0,
    });

    const second = online.register("host-a", socket("new-control"));
    expect(second.slot.epoch).not.toBe(first.slot.epoch);
    expect(second.retired?.control).toBe(oldControl);
    expect(second.retired?.pending.map((entry) => entry.client)).toEqual([oldClient]);
    expect(online.hostCount).toBe(1);
    expect(online.pendingCount).toBe(0);

    // 旧控制连接迟到的 close：epoch 对不上，什么都不做（也不误收新登记那一批）
    expect(online.unregister("host-a", first.slot.epoch)).toBeUndefined();
    expect(online.hostCount).toBe(1);
  });

  it("attachId 只在同一个 epoch 里认领得上：控制连接没了 / 换过 epoch 都算认不得", () => {
    const online = new Online();
    const slot = online.register("host-b", socket("control")).slot;
    online.addPending({
      attachId: "attach-1-0000000000",
      hostId: "host-b",
      epoch: slot.epoch,
      client: socket("client"),
      expiresAt: 0,
    });

    // 控制连接断了：那一格跟着被清掉
    const retired = online.unregister("host-b", slot.epoch);
    expect(retired?.pending).toHaveLength(1);
    expect(online.takePending("attach-1-0000000000")).toBeUndefined();

    // 换过 epoch 的待配对：认领不上
    const again = online.register("host-b", socket("control-2")).slot;
    online.addPending({
      attachId: "attach-2-0000000000",
      hostId: "host-b",
      epoch: again.epoch - 1,
      client: socket("client-2"),
      expiresAt: 0,
    });
    expect(online.takePending("attach-2-0000000000")).toBeUndefined();
  });

  it("认领一次就摘掉：第二次认领认不得；客户端先断了就 dropPending", () => {
    const online = new Online();
    const slot = online.register("host-c", socket("control")).slot;
    online.addPending({
      attachId: "attach-3-0000000000",
      hostId: "host-c",
      epoch: slot.epoch,
      client: socket("client"),
      expiresAt: 0,
    });
    expect(online.takePending("attach-3-0000000000")?.slot.hostId).toBe("host-c");
    expect(online.takePending("attach-3-0000000000")).toBeUndefined();

    online.addPending({
      attachId: "attach-4-0000000000",
      hostId: "host-c",
      epoch: slot.epoch,
      client: socket("client"),
      expiresAt: 0,
    });
    expect(online.dropPending("attach-4-0000000000")).toBeDefined();
    expect(online.pendingCount).toBe(0);
  });
});
