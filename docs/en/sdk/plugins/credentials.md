# Credentials plugin (credentials)

The `credentials` plugin provides `app.credentials`: it creates, lists, revokes and verifies access tokens, and mounts `credentials.create`, `credentials.list` and `credentials.revoke`. It is preinstalled on `App`; the token check in `hostProcedure` and the local token of `trpc` both rely on this service.

## What it provides

| Item | Content |
|---|---|
| Exports | `CredentialsPlugin`, `Credentials`, `ensureLocalToken`, `localToken` and the type `CredentialRow` from the package root; the plugin directory also exports the type `CredentialsDeps`, and its `records.ts` defines `credentialRowSchema` |
| Plugin id | `credentials` |
| Service field | `app.credentials` (`Credentials`) |
| Routes | `credentials.create`, `credentials.list`, `credentials.revoke` |
| Tables | `credentials` (`id`, `payload`, generated columns `digest` and `created_at`, index on `digest`) |
| Files | the local token `<data root>/v2/run/token` (mode `0600`, a single line) |
| Settings | Registers no field |

`install` creates the `Credentials` instance, puts it on `app.credentials`, and adds `credentialsRoutes` to `app.routes`.

## Credential rows

| Field | Meaning |
|---|---|
| `id` | Credential id |
| `digest` | SHA-256 digest of the token in hexadecimal; the plaintext is not stored |
| `note` | A note: the value of `token create --note`, or `local` for the local token |
| `created_at` | Millisecond timestamp |
| `revoked_at` | Time of revocation, or `null` while valid |

## Management routes

| Route | Input | Output |
|---|---|---|
| `credentials.create` | `{ note }` | `{ credential, token }`; the plaintext `token` is returned only this once and the row keeps only the digest |
| `credentials.list` | none | `{ credentials }` (all credential rows, ordered by `created_at` descending, then `id`) |
| `credentials.revoke` | `{ credential_id }` | `{ credential }`: the revoked row; `revoked_at` is the revocation time (an already revoked row keeps its first time, so whether it was already revoked is visible); an unknown id answers `credential-missing` |

These three routes use the same `Credentials` methods as `agents-host token create / list / revoke`; the routes require a running host and a connected client, while the CLI subcommands open the database of that data root directly.

## Service methods

| Method | Effect |
|---|---|
| `create(note)` | Mints a credential and returns `{ credential, token }`; the token is the base64url encoding of 32 random bytes and is visible only at this point |
| `list()` | Lists all credentials, ordered by `created_at` descending, then `id` |
| `revoke(id)` | Revokes a credential; `undefined` when the id is unknown; an already revoked credential keeps its first revocation time and reports `alreadyRevoked: true` |
| `verify(token)` | Looks the credential up by digest; `undefined` when it does not exist or has been revoked |

## Using tokens

- A client connecting to the WebSocket of `TrpcPlugin` carries `token` in the handshake, and every `hostProcedure` verifies it through `app.credentials.verify(token)`. A missing token, a token from another data root or a revoked one answers `unauthorized`; the message is the Chinese source string `宿主访问令牌无效`, which has no entry in `en.ts`, so an English host prints it as it is.
- The local token: when `TrpcServe` listens on the loopback address (`LOOPBACK_ADDRESS`, that is `127.0.0.1`), it first calls `ensureLocalToken(app.credentials, paths.tokenFile)` to write `run/token` and only then binds the port. A token already in that file that still verifies is kept as it is; otherwise a credential noted `local` is minted and the file is rewritten, so a token revoked in the database is no longer handed out.
- Other devices: mint a token with `agents-host token create --note <note>`; the plaintext is printed once at creation.
- The management commands open the database of that data root directly and do not need a running host: `agents-host token create --note <note>`, `token list` and `token revoke <id>`. Their output is described in [Runtime environment](../../host/reference.md).

## Dependencies and limits

- `TrpcPlugin` declares `requires: ["credentials"]`: without this plugin registered, `app.start()` does not install `trpc`; while `trpc` is installed, `app.unuse("credentials")` is refused with `plugin-in-use`. No other built-in plugin depends on this one through `requires`.
- Tokens carry no expiry, scope or quota: one token reaches every `hostProcedure`, and revoking it is the only way to make it invalid. `note` takes no part in verification and may be an empty string.
- The plaintext is returned once at creation; only the digest is stored, and neither the rows returned by `list()` nor by `revoke()` contain a token.

## Uninstalling

The plugin has no `uninstall`: `app.unuse("credentials")` and `app.stop()` remove the `credentials.*` routes and the `app.credentials` field, while the stored credentials and `run/token` stay. `trpc` depends on this plugin through `requires`, so the uninstall is refused with `plugin-in-use` while `trpc` is still running; the token check in `hostProcedure` needs this service as well.

## Related pages

- [Plugins](index.md): the plugin interface and assembly order
- [Runtime environment](../../host/reference.md): `run/token` and the output of the `token` subcommands
- [Settings](../../host/guide/settings.md): where credentials and keys are kept
- [SDK](../reference.md): `TrpcPlugin`, `hostProcedure` and the token check
- [Client and extensions](../reference.md): `connectHost` and reading the token file
- [SQLite store](sqlite-store.md): the `credentials` table
