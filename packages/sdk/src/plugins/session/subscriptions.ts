export class SubscriptionBag {
  private readonly offs: Array<() => void> = [];

  add(off: () => void): void {
    this.offs.push(off);
  }

  dispose(): void {
    for (const off of this.offs.splice(0)) off();
  }
}
