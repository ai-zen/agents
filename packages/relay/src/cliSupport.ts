export class UsageError extends Error {}

export function writeStderr(line: string): void {
  process.stderr.write(`${line}\n`);
}

export async function waitForSignal(): Promise<void> {
  await new Promise<void>((resolve) => {
    const finish = (): void => {
      process.off("SIGINT", finish);
      process.off("SIGTERM", finish);
      resolve();
    };
    process.on("SIGINT", finish);
    process.on("SIGTERM", finish);
  });
}

export function hostAddressOf(value: string | undefined): string {
  if (value === undefined) throw new UsageError("Cannot read --host: no address follows");
  if (value.trim() === "") throw new UsageError("Cannot read --host: the address is empty");
  return value;
}

export function portNumberOf(value: string | undefined): number {
  if (value === undefined) throw new UsageError("Cannot read --port: no number follows");
  const parsed = Number(value);
  if (value.trim() === "" || !Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
    throw new UsageError(`Cannot read --port: "${value}" is not a port number`);
  }
  return parsed;
}

export function refusePublicAfterHost(hostAsked: boolean): void {
  if (!hostAsked) return;
  throw new UsageError(
    "Cannot read command line: --host already picks the listen address, do not give --public as well",
  );
}

export function refuseHostAfterPublic(publicAsked: boolean): void {
  if (!publicAsked) return;
  throw new UsageError(
    "Cannot read command line: --public already picks the listen address, do not give --host as well",
  );
}
