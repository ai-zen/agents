export class SessionScoped<T> {
  private readonly sessions = new Map<string, T>();

  protected get(session_id: string): T | undefined {
    return this.sessions.get(session_id);
  }

  protected set(session_id: string, value: T): void {
    this.sessions.set(session_id, value);
  }

  protected entries(): IterableIterator<[string, T]> {
    return this.sessions.entries();
  }

  protected keys(): IterableIterator<string> {
    return this.sessions.keys();
  }

  forget(session_id: string): void {
    this.sessions.delete(session_id);
  }

  clear(): void {
    this.sessions.clear();
  }
}
