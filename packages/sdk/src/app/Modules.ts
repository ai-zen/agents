import type { RecordUndo } from "./scope.js";

type ModuleCell = "start" | "close";

export class Modules {
  private readonly values = new Map<string, unknown>();

  constructor(private readonly record?: RecordUndo) {}

  has(name: string): boolean {
    return this.values.has(name);
  }

  get<T>(name: string): T | undefined {
    return this.values.get(name) as T | undefined;
  }

  names(): string[] {
    return [...this.values.keys()];
  }

  set(name: string, value: unknown): void {
    if (this.values.has(name)) throw new Error(`模块重名：${name}`);
    this.values.set(name, value);

    this.record?.(() => this.values.delete(name));
  }

  async start(): Promise<void> {
    await this.run("start", "这几个模块没起来", [...this.values]);
  }

  async close(): Promise<void> {
    await this.run("close", "这几个模块收尾没做完", [...this.values].reverse());
  }

  private async run(
    cell: ModuleCell,
    failure: string,
    entries: readonly (readonly [string, unknown])[],
  ): Promise<void> {
    const failed: { readonly name: string; readonly cause: unknown }[] = [];
    for (const [name, value] of entries) {
      const action = actionOf(value, cell);
      if (action === undefined) continue;
      try {
        await action();
      } catch (cause) {
        failed.push({ name, cause });
      }
    }
    if (failed.length === 0) return;
    throw new AggregateError(
      failed.map((one) => one.cause),
      `${failure}：${failed.map((one) => one.name).join("、")}`,
    );
  }
}

function actionOf(value: unknown, cell: ModuleCell): (() => void | Promise<void>) | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const action = (value as Readonly<Record<ModuleCell, unknown>>)[cell];
  if (typeof action !== "function") return undefined;
  return () => (action as () => void | Promise<void>).call(value);
}
