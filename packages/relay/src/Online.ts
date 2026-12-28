import type { WebSocket } from "ws";

export interface HostSlot {
  readonly hostId: string;
  readonly epoch: number;
  readonly control: WebSocket;
  readonly data: Set<WebSocket>;
  readonly clients: Set<WebSocket>;
}

export interface PendingAttach {
  readonly attachId: string;
  readonly hostId: string;
  readonly epoch: number;
  readonly client: WebSocket;
  readonly expires_at: number;
}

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

  slotOf(hostId: string): HostSlot | undefined {
    return this.hosts.get(hostId);
  }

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

  unregister(hostId: string, epoch: number): Retired | undefined {
    const slot = this.hosts.get(hostId);
    if (slot === undefined || slot.epoch !== epoch) return undefined;
    this.hosts.delete(hostId);
    return this.retire(slot);
  }

  addPending(entry: PendingAttach): void {
    this.pending.set(entry.attachId, entry);
  }

  dropPending(attachId: string): PendingAttach | undefined {
    const found = this.pending.get(attachId);
    if (found !== undefined) this.pending.delete(attachId);
    return found;
  }

  takePending(attachId: string): { pending: PendingAttach; slot: HostSlot } | undefined {
    const pending = this.pending.get(attachId);
    if (pending === undefined) return undefined;
    this.pending.delete(attachId);
    const slot = this.hosts.get(pending.hostId);
    if (slot === undefined || slot.epoch !== pending.epoch) return undefined;
    return { pending, slot };
  }

  get hostCount(): number {
    return this.hosts.size;
  }

  get pendingCount(): number {
    return this.pending.size;
  }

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
