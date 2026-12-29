# Asset plugin (asset)

The `asset` plugin provides `app.assets` (the asset service), and mounts the `asset.get`, `asset.upload` and `asset.list` procedures. It is preinstalled on `App`: image input and the assets behind `view_image` and `generate_image` are its responsibility.

## What it provides

| Item | Content |
|---|---|
| Exports | `AssetPlugin`, `Assets`, `assetIdsOf`, `assetRoutes`, `assetRowSchema` and the type `AssetRow` from the package root; the plugin directory also exports the type `AssetDeps`, and `imageSectionOf` is defined in its `records.ts` |
| Plugin id | `asset` |
| Service field | `app.assets` (`Assets`) |
| Routes | `asset.get`, `asset.upload`, `asset.list` (`assetRoutes`) |
| Tables | `assets` (`id`, `payload`, generated columns `sha256` and `created_at`, unique index on `sha256`), `asset_files` (composite primary key `asset_id`, `endpoint_id`, `fileId`) |
| Bytes | Stored through `app.blobs`; with `file-blobs` they live in `<data root>/v2/assets/<sha256>` |
| Settings | Registers no field; `Models.pickImageModel` reads `default_image_model` |

`install` creates `Assets`, puts it on `app.assets`, and adds `assetRoutes` to `app.routes`.

The image-model view now lives on `app.models` (`image_models()` / `pickImageModel()`): besides the `assets` domain, `generate_image` also requires at least one image model in the catalog, and is otherwise dropped during capability assembly with `image-models-missing`, see [Capabilities](../../host/guide/capabilities.md).

## Asset rows and bytes

| Field | Meaning |
|---|---|
| `id` | Asset id |
| `sha256` | SHA-256 digest of the bytes, unique in the `assets` table |
| `mime` | Image type |
| `name` | Optional file name |
| `size` | Size in bytes |
| `created_at` | Millisecond timestamp |
| `width` / `height` | Optional, read from the image itself |

- The same bytes produce one row only: when the digest is already present the existing row is reused, so `mime` and `name` stay as first written.
- Bytes are stored in `app.blobs` keyed by digest; reading checks the row and the bytes separately and answers `asset-missing` and `asset-bytes-missing` respectively.
- A single image may be at most 4194304 bytes (`MAX_ASSET_BYTES`, 4MB); going over answers `asset-too-large` and nothing is truncated.
- The `file_id` obtained from an endpoint is recorded in `asset_files`, so later requests can refer to it per endpoint.

## Procedures

| Procedure | Input | Output |
|---|---|---|
| `asset.get` | `{ asset_id }` | `{ mime, base64 }`; `asset-missing` when the row is absent, `asset-bytes-missing` when the bytes are |
| `asset.upload` | `{ name?, mime, base64, session_id? }` | `{ asset }`; `asset-too-large` over the limit |
| `asset.list` | `{ session_id }` | `{ assets }`: the image assets referenced by that session's messages, ordered by `created_at` then `id` |

`session_id` only serves to determine the upload endpoint: for a running session its model endpoint is used, for a session that only has a row the model is resolved from that row. When resolution fails or the session id is unknown, the asset is stored as usual and only the endpoint upload is skipped. `asset.list` does not check that the session exists and answers an empty list when no image is referenced; assets are collected from the image sections of stored messages and of the running session's current messages.

## The endpoint Files API

The upload happens after the row is written:

- The endpoint does not declare `capabilities.files_api`, or no endpoint can be determined: nothing is uploaded and the image goes out inline as base64.
- The endpoint declares `capabilities.files_api`: a form is posted to `<base_url>/files` (fields `purpose=user_data` and `file`), and the `id` in the response is written to `asset_files`.
- A failed upload does not affect the asset: it is only logged, for example `Could not upload asset "{id}" to "{url}/files": {why}`.
- One asset is uploaded once per endpoint: an existing `asset_files` row is skipped.

## Relation to model content and the built-in tools

- Outgoing expansion: before a request is sent, the model business conversion expands each `asset` section into a neutral section — a file section when that endpoint already has a `file_id`, otherwise an image section with a `data:` URL for images and a file section with a `data:` URL for other files; the dialect maps it to its own protocol. When the row or the bytes are missing, or the model does not accept that kind of input, the section is replaced with a short note and the request is still sent.
- `view_image` stores a local image as an asset and returns it as an image section; `generate_image` stores the generated image and returns it the same way. Both use the `assets` domain and therefore this plugin's service, see [Tools](../../host/guide/capabilities.md).
- Session deletion: `session.delete` releases assets no longer referenced by any session — row, `asset_files` and byte file are removed, and the `asset_count` field of that procedure reports how many were released.

## Uninstalling

The plugin has no `uninstall`: `app.unuse("asset")` and `app.stop()` remove the `asset.*` routes and the `app.assets` field, while stored rows and byte files stay as they are. Without the plugin the `assets` domain is absent, tools that require it (`view_image`, `generate_image`) are rejected during assembly with `missing-domain`, and the image rewrite is no longer attached to sessions.

## Related pages

- [Plugins](index.md): the plugin interface and assembly order
- [File blob store](file-blobs.md): where asset bytes live
- [SQLite store](sqlite-store.md): the `assets` and `asset_files` tables
- [Tools](../../host/guide/capabilities.md): `view_image` and `generate_image`
- [Settings](../../host/guide/settings.md): `default_image_model`
- [Sessions](../../host/guide/sessions.md): image sections in messages and `session.delete`
