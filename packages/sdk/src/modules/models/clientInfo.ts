import { randomUUID } from "node:crypto";

export function newProviderSessionId(): string {
  return `az-${randomUUID()}`;
}
