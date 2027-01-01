import {
  Credentials,
  SqliteStore,
  coreIds,
  pathsFor,
  systemClock,
  type CredentialRow,
} from "@ai-zen/agents-sdk";
import { writeStderr } from "@ai-zen/agents-relay";
import type { TokenCommand } from "./options.js";

function isoTime(at: number): string {
  return new Date(at).toISOString();
}

export async function runToken(command: TokenCommand): Promise<number> {
  const paths = pathsFor(command.dataRoot);

  const store = await SqliteStore.open(paths.databaseFile);

  try {
    const credentials = new Credentials({ store, clock: systemClock, ids: coreIds });

    if (command.kind === "create") {
      const { credential, token } = await credentials.create(command.note);
      const head = [`Credential: ${credential.id}`];
      if (command.note !== "") head.push(`Note: ${command.note}`);

      process.stdout.write(`${head.join("\n")}\n\n${token}\n\n`);
      process.stdout.write(
        "This token is shown only once; the store keeps only its SHA-256 digest\n",
      );
      process.stdout.write(
        "Hand it to the device that connects, as the token that device presents\n",
      );
      return 0;
    }

    if (command.kind === "list") {
      const rows = await credentials.list();
      if (rows.length === 0) {
        process.stdout.write(
          'No credentials yet. Create one with "agents-host token create --note <note>"\n',
        );
        return 0;
      }
      process.stdout.write(`${rows.map(formatCredential).join("\n")}\n`);
      return 0;
    }

    const revoked = await credentials.revoke(command.id);
    if (revoked === undefined) {
      writeStderr(`Cannot revoke a credential the store does not have: "${command.id}"`);
      return 1;
    }
    process.stdout.write(`Revoked ${revoked.credential.id}\n`);
    const revoked_at = revoked.credential.revoked_at;

    if (revoked.alreadyRevoked && revoked_at !== null) {
      process.stdout.write(`Already revoked at ${isoTime(revoked_at)}\n`);
    }
    return 0;
  } finally {
    await store.close();
  }
}

function formatCredential(row: CredentialRow): string {
  const status = row.revoked_at === null ? "valid" : `revoked (${isoTime(row.revoked_at)})`;
  return row.note === "" ? `${row.id}  ${status}` : `${row.id}  ${status}  ${row.note}`;
}
