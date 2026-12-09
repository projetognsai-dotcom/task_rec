# Request: data → lead

## 1. Capability declaration (assets for every member)

`TR.store.uploadAsset` uses `TR.use('assets')`. According to `describe_capabilities` (contract 0.2.101):

> Declare `capabilities: {assets: {}}`: only Editors and up get it, others get `null` from `use("assets")`.
> Only if the user wants uploads from non-editors, declare `{assets: {upload: "interact"}}`.

In Task REC the "members" are the office's colleagues. On the platform they are usually **viewers or
contributors, not editors**. A member who records a task (image of the Pop, video, attachments) would get
`null` from `use('assets')`. Today `TR.store` falls back to IndexedDB on that computer (`local:` ids).
The task still works, but **the file is visible only on that computer**.

Please declare, together with `db`:

```
capabilities: { db: {...as planned...}, assets: { upload: "interact" } }
```

(Plus `user` if another node needs it; data does not call `user` directly.)

Note: under `upload: "interact"` a contributor can list and delete only their own assets.
`TR.store.deleteAsset` already handles the error: it logs a warning and does not break the flow.

## 2. Accepted asset types

The platform does not accept xlsx/docx/zip and the like. `TR.store.uploadAsset` already wraps those
types as text/plain (`TASKREC-B64 v1 <type> <name>` + base64, id `b64:<id>`) and `assetBlob(id)`
restores the original Blob. No action needed. This is a heads-up so nobody uses `/_blob/<id>` directly
for a `b64:` id. Use `TR.store.assetUrl(id)` / `assetBlob(id)`.

## 3. Note for the ui node (already resolved)

`TR.data.tasks.archive(ids, true)` now writes `archivedAt: Date.now()` and clears it (`null`) on unarchive
(request 2 in `ui-to-lead.md`). It is not part of the version snapshot.
