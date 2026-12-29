import { createHash, randomBytes } from "node:crypto";

import type { App } from "../../app/App.js";
import type { CredentialRow } from "./records.js";

export type CredentialsDeps = Pick<App, "store" | "clock" | "ids">;

export class Credentials {
  constructor(private readonly app: CredentialsDeps) {}

  create(note: string): { credential: CredentialRow; token: string } {
    const token = randomBytes(32).toString("base64url");
    const credential: CredentialRow = {
      id: this.app.ids.next(),
      digest: digestOf(token),
      note,
      created_at: this.app.clock.now(),
      revoked_at: null,
    };
    this.app.store.credentials.put(credential);
    return { credential, token };
  }

  list(): CredentialRow[] {
    return this.app.store.credentials.list();
  }

  revoke(id: string): { credential: CredentialRow; alreadyRevoked: boolean } | undefined {
    const current = this.app.store.credentials.get(id);
    if (current === undefined) return undefined;
    if (current.revoked_at !== null) return { credential: current, alreadyRevoked: true };

    const credential: CredentialRow = {
      ...current,
      revoked_at: this.app.clock.now(),
    };
    this.app.store.credentials.put(credential);
    return { credential, alreadyRevoked: false };
  }

  verify(token: string): CredentialRow | undefined {
    const row = this.app.store.credentials.byDigest(digestOf(token));
    if (row === undefined || row.revoked_at !== null) return undefined;
    return row;
  }
}

function digestOf(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}
