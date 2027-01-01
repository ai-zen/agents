export class Attendance {
  private readonly attendants = new Map<string, Set<AbortSignal>>();

  private readonly attendedBy = new Map<AbortSignal, Set<string>>();

  constructor(private readonly onChanged: (id: string) => void) {}

  isAttended(id: string): boolean {
    const holders = this.attendants.get(id);
    return holders !== undefined && holders.size > 0;
  }

  hold(id: string, connection: AbortSignal): void {
    if (connection.aborted) return;
    let holders = this.attendants.get(id);
    const before = holders?.size ?? 0;
    if (holders === undefined) {
      holders = new Set();
      this.attendants.set(id, holders);
    }
    holders.add(connection);
    let held = this.attendedBy.get(connection);
    if (held === undefined) {
      held = new Set();
      this.attendedBy.set(connection, held);
      connection.addEventListener("abort", () => this.drop(connection), { once: true });
    }
    held.add(id);
    if (before === 0) this.onChanged(id);
  }

  release(id: string, connection: AbortSignal): void {
    const holders = this.attendants.get(id);
    if (holders === undefined || !holders.delete(connection)) return;
    const held = this.attendedBy.get(connection);
    held?.delete(id);
    if (held !== undefined && held.size === 0) this.attendedBy.delete(connection);
    if (holders.size === 0) {
      this.attendants.delete(id);
      this.onChanged(id);
    }
  }

  clear(id: string): void {
    const holders = this.attendants.get(id);
    if (holders === undefined) return;
    this.attendants.delete(id);
    for (const connection of holders) {
      const held = this.attendedBy.get(connection);
      if (held === undefined) continue;
      held.delete(id);
      if (held.size === 0) this.attendedBy.delete(connection);
    }
    this.onChanged(id);
  }

  reset(): void {
    this.attendants.clear();
    this.attendedBy.clear();
  }

  private drop(connection: AbortSignal): void {
    const held = this.attendedBy.get(connection);
    if (held === undefined) return;
    this.attendedBy.delete(connection);
    for (const id of held) {
      const holders = this.attendants.get(id);
      if (holders === undefined || !holders.delete(connection)) continue;
      if (holders.size === 0) {
        this.attendants.delete(id);
        this.onChanged(id);
      }
    }
  }
}
