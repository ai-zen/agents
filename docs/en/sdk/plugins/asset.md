# Asset plugin (asset)

The `asset` plugin provides `app.assets` (the asset service) and `app.images` (the image model view), and mounts the `asset.get`, `asset.upload` and `asset.list` procedures. It is preinstalled on `App`: image input and the assets behind `view_image` and `generate_image` are its responsibility.

## What it provides

| Item | Content |
|---|---|
| Exports | `AssetPlugin`, `Assets`, `assetIdsOf`, `assetRoutes`, `assetRowSchema` and the type `AssetRow` from the package root; the plugin directory also exports `Images` and the types `AssetDeps`, `ImageDeps`, and `imageSectionOf` is defined in its `records.ts` |
| Plugin id | `asset` |
| Service field | `app.assets` (`Assets`); `app.images` (`Images`) |
| Routes | `asset.get`, `asset.upload`, `asset.list` (`assetRoutes`) |
| Tables | `assets` (`id`, `payload`, generated columns `sha256` and `createdAt`, unique index on `sha256`), `asset_files` (composite primary key `assetId`, `endpointId`, `fileId`) |
| Bytes | Stored through `app.blobs`; with `file-blobs` they live in `<data root>/v2/assets/<sha256>` |
| Settings | Registers no field; `Images.pick` reads `defaultImageModel` |

`install` creates `Assets` and `Images`, puts them on `app.assets` and `app.images`, and adds `assetRoutes` to `app.routes`.

`app.images` is not part of `ServiceMap`, so `app.hasService("images")` says nothing about it: during capability assembly the `images` domain counts as present when `app.images` exists and the configuration holds an image model, see [Capabilities](../../host/guide/capabilities.md).

## Asset rows and bytes

| Field | Meaning |
|---|---|
| `id` | Asset id |
| `sha256` | SHA-256 digest of the bytes, unique in the `assets` table |
| `mime` | Image type |
| `name` | Optional file name |
| `size` | Size in bytes |
| `createdAt` | Millisecond timestamp |
| `width` / `height` | Optional, read from the image itself |

- The same bytes produce one row only: when the digest is already present the existing row is reused, so `mime` and `name` stay as first written.
- Bytes are stored in `app.blobs` keyed by digest; reading checks the row and the bytes separately and answers `asset-missing` and `asset-bytes-missing` respectively.
- A single image may be at most 4194304 bytes (`MAX_ASSET_BYTES`, 4MB); going over answers `asset-too-large` and nothing is truncated.
- The `file_id` obtained from an endpoint is recorded in `asset_files`, so later requests can refer to it per endpoint.

## Procedures

| Procedure | Input | Output |
|---|---|---|
| `asset.get` | `{ assetId }` | `{ mime, base64 }`; `asset-missing` when the row is absent, `asset-bytes-missing` when the bytes are |
| `asset.upload` | `{ name?, mime, base64, sessionId? }` | `{ asset }`; `asset-too-large` over the limit |
| `asset.list` | `{ sessionId }` | `{ assets }`: the image assets referenced by that session's messages, ordered by `createdAt` then `id` |

`sessionId` only serves to determine the upload endpoint: for a running session its model endpoint is used, for a session that only has a row the model is resolved from that row. When resolution fails or the session id is unknown, the asset is stored as usual and only the endpoint upload is skipped. `asset.list` does not check that the session exists and answers an empty list when no image is referenced; assets are collected from the image sections of stored messages and of the running session's current messages.

## The endpoint Files API

The upload happens after the row is written:

- The endpoint does not declare `capabilities.filesApi`, or no endpoint can be determined: nothing is uploaded and the image goes out inline as base64.
- The endpoint declares `capabilities.filesApi`: a form is posted to `<baseUrl>/files` (fields `purpose=user_data` and `file`), and the `id` in the response is written to `asset_files`.
- A failed upload does not affect the asset: it is only logged, for example `Could not upload asset "{id}" to "{url}/files": {why}`.
- One asset is uploaded once per endpoint: an existing `asset_files` row is skipped.

## Relation to model content and the built-in tools

- Outgoing rewrite: when a session is assembled, `assetTransportHooks` is attached to the agent and rewrites image sections in the `innerLoopStart` stage — `{ type: "file", file_id }` when that endpoint already has a `file_id`, otherwise a `data:` URL. When the row or the bytes are missing, or the model does not accept image input, the section is replaced with a short note and the request is still sent.
- `view_image` stores a local image as an asset and returns it as an image section; `generate_image` stores the generated image and returns it the same way. Both use the `assets` domain and therefore this plugin's service, see [Tools](../../host/guide/capabilities.md).
- Session deletion: `session.delete` releases assets no longer referenced by any session — row, `asset_files` and byte file are removed, and the `assets` field of that procedure reports how many were released.

## Uninstalling

The plugin has no `uninstall`: `app.unuse("asset")` and `app.stop()` remove the `asset.*` routes and the `app.assets` / `app.images` fields, while stored rows and byte files stay as they are. Without the plugin the `assets` domain is absent, tools that require it (`view_image`, `generate_image`) are rejected during assembly with `missing-domain`, and the image rewrite is no longer attached to sessions.

## Related pages

- [Plugins](index.md): the plugin interface and assembly order
- [File blob store](file-blobs.md): where asset bytes live
- [SQLite store](sqlite-store.md): the `assets` and `asset_files` tables
- [Tools](../../host/guide/capabilities.md): `view_image` and `generate_image`
- [Settings](../../host/guide/settings.md): `defaultImageModel`
- [Sessions](../../host/guide/sessions.md): image sections in messages and `session.delete`
