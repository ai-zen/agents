/**
 * 中转内存里那两张表：在线表（`hostId → 一条控制连接 ＋ 它的 epoch`）与待配对表（`attachId → 一个等着的客户端`）。
 *
 * 就这两张，**不落盘、不落库、不排队、不存任何一帧的载荷**：这本册子的两样东西加起来只是
 * 「此刻谁连着、谁在等谁的 `attachId`」。进程一死全没（重启之后宿主与客户端各自的重连把它重建起来）。
 *
 * `epoch`：每条控制连接一个新号（进程内单调递增）。数据连接与待配对都挂在它下面 —— 于是「顶号」与
 * 「控制连接断了」两件事都能按 epoch 一次性把那一批 socket 收干净，也不会误收新登记那一批。
 *
 * 这里不碰 socket 的开关（那是 `Relay.ts` 的事）：只记账，并把要收掉的那一批交回去。
 */
import type { WebSocket } from "ws";

/** 在线表一条：一条控制连接，加上挂在它这个 epoch 下的数据连接与客户端连接 */
export interface HostSlot {
  readonly hostId: string;
  readonly epoch: number;
  readonly control: WebSocket;
  readonly data: Set<WebSocket>;
  readonly clients: Set<WebSocket>;
}

/** 待配对表一条：一个客户端在等宿主 `/a` 上来认领它的 `attachId` */
export interface PendingAttach {
  readonly attachId: string;
  readonly hostId: string;
  readonly epoch: number;
  readonly client: WebSocket;
  readonly expiresAt: number;
}

/** 收掉一整批（顶号 / 控制连接断了 / 宿主正常关）：调用方把这几个集合里的 socket 全关掉 */
export interface Retired {
  readonly control: WebSocket;
  readonly data: readonly WebSocket[];
  readonly clients: readonly WebSocket[];
  readonly pending: readonly PendingAttach[];
}

export class Online {
  private readonly hosts = new Map<string, HostSlot>();
  private readonly pending = new Map<string, PendingAttach>();
  private nextEpoch = 1;

  /** 这条控制连接登在哪个 hostId 上 */
  slotOf(hostId: string): HostSlot | undefined {
    return this.hosts.get(hostId);
  }

  /**
   * 登记一条控制连接。同一个 `hostId` 上**已经有一条活着的**时 —— 顶号：把旧那一条连同它那个 epoch 的
   * 待配对 / 数据连接 / 客户端连接一起交回去（调用方收掉），新连接拿一个新 epoch 上岗。
   *
   * 旧那一条不存在（从没登记过、或者控制连接早断了）时 `retired` 是 `undefined` —— 复用的是同一个 id，
   * 不是同一条连接。
   */
  register(hostId: string, control: WebSocket): { slot: HostSlot; retired: Retired | undefined } {
    const previous = this.hosts.get(hostId);
    const retired = previous === undefined ? undefined : this.retire(previous);
    const slot: HostSlot = {
      hostId,
      epoch: this.nextEpoch,
      control,
      data: new Set(),
      clients: new Set(),
    };
    this.nextEpoch += 1;
    this.hosts.set(hostId, slot);
    return { slot, retired };
  }

  /**
   * 摘掉一条控制连接。epoch 对不上（这条控制连接早被顶掉了）就是 `undefined`：**顶号那次已经收过一遍，
   * 旧那条迟到的 close 不再收第二次**（否则会把新登记那一批的 socket 误收掉）。
   */
  unregister(hostId: string, epoch: number): Retired | undefined {
    const slot = this.hosts.get(hostId);
    if (slot === undefined || slot.epoch !== epoch) return undefined;
    this.hosts.delete(hostId);
    return this.retire(slot);
  }

  /** 一个客户端连上来了，等宿主 `/a` 上来自报这个 `attachId` */
  addPending(entry: PendingAttach): void {
    this.pending.set(entry.attachId, entry);
  }

  /** 客户端在配对之前自己断了 / 过时了：那一格摘掉就行（没有别的要递到对面） */
  dropPending(attachId: string): PendingAttach | undefined {
    const found = this.pending.get(attachId);
    if (found !== undefined) this.pending.delete(attachId);
    return found;
  }

  /**
   * 宿主 `/a` 上来认领：认得（还在表上、它的 hostId 此刻还有控制连接、那个控制连接的 epoch 没换）就
   * 把这一格摘下来并交出两端；认不得（过时、被顶号收掉、从来就没有）就 `undefined` —— 调用方按
   * `4004` 关掉宿主那条 `/a`。
   */
  takePending(attachId: string): { pending: PendingAttach; slot: HostSlot } | undefined {
    const pending = this.pending.get(attachId);
    if (pending === undefined) return undefined;
    this.pending.delete(attachId);
    const slot = this.hosts.get(pending.hostId);
    if (slot === undefined || slot.epoch !== pending.epoch) return undefined;
    return { pending, slot };
  }

  /** 此刻在线几台（只给用例与调试读，不进日志：日志只记事件与 hostId） */
  get hostCount(): number {
    return this.hosts.size;
  }

  /** 此刻等着配对几格 */
  get pendingCount(): number {
    return this.pending.size;
  }

  /** 把一条在线记录摘下来，连同挂在它这个 epoch 下的待配对一起交出去 */
  private retire(slot: HostSlot): Retired {
    const pending: PendingAttach[] = [];
    for (const [attachId, entry] of [...this.pending]) {
      if (entry.hostId === slot.hostId && entry.epoch === slot.epoch) {
        this.pending.delete(attachId);
        pending.push(entry);
      }
    }
    return {
      control: slot.control,
      data: [...slot.data],
      clients: [...slot.clients],
      pending,
    };
  }
}
