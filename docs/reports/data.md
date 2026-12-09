# Report: data node

## Files

| File | What it does |
|---|---|
| `src/js/10-store.js` | `TR.store`: db capability + local fallback (localStorage for documents, IndexedDB for blobs), watch with a 10 s timer, assets |
| `src/js/12-data.js` | `TR.data`: cfg, areas, tasks (versions/revert), chats, runs, vault, vaultItems; `TR.data._ui` (adapter over TR.ui) |
| `src/js/15-auth.js` | `TR.auth`: PBKDF2 passwords, session, team; views `setup`, `login`, `team` |
| `src/js/16-audit.js` | `TR.audit`: aggregated log, `history` view, versions modal |
| `src/css/15-data.css` | Styles with the `dt-` prefix (auth, team, versions, history, `dt-fb-*` fallbacks) |
| `tests/mocks/db-mock.js` | In-memory mock of the db API (`window.__TR_DB_MOCK__` or `createDbMock()` in Node) |
| `tests/data/*` | `lib.js`, `assets-mock.js`, `smoke.js`, `store.test.js`, `data.test.js`, `ui.test.js`, `shots/` |
| `docs/requests/data-to-lead.md` | Request: declare `assets: {upload: "interact"}` (and a note on `archivedAt` for ui) |

## Public API

### `TR.store`
- **Startup and mode**
  - `ready` → `Promise<'db'|'local'>`; `mode`; `slowStart` (the db took more than 10 s on the first read).
  - Picking the mode:
    - `localStorage['taskrec.forceLocal']='1'` forces local mode.
    - Otherwise it uses `window.__TR_DB_MOCK__`.
    - Otherwise it uses `TR.use('db')`.
    - If db is null, fails with a lifecycle error or `revoked`, it switches to local mode.
- **Documents and queries**
  - `get(path)`, `set(path, obj)`, `update(path, patch)` (nested objects merge, arrays replace, the document must exist), `del(path)`.
  - `list(coll, {where, orderBy:[f,dir], limit})` → `[{id, ...data}]`. Results are copies, so mutating them does not affect the cache.
  - Writes:
    - One queue per document.
    - One automatic retry on `unavailable`.
    - Rejects bodies over 256 KiB with `invalid_argument` and a friendly message.
- **`modify(path, fn, {lease})`**
  - Read-modify-write inside the queue. `fn` returning `undefined` skips the write; `null` deletes the document.
  - `lease:true` uses `acquire` (15 s) for concurrency across tabs and devices.
- **`watch(path, cb, query?, {onStatus}?)`** → `unsubscribe`
  - One platform subscription per path+query, shared by every watcher.
  - The callback receives `cb(data, {fromCache, status})`.
  - After 10 s without a confirmed snapshot the status becomes `'slow'`.
  - On a terminal `unavailable` error it resubscribes with backoff (3/8/15/30/60 s).
  - Emits bus `store:status`; `status()` lists the subscriptions.
- **Assets**
  - `uploadAsset(blob, name)` → `{id, url, sizeBytes, contentType}`.
  - `assetUrl(id)` → url or a Promise of an objectURL; `assetBlob(id)`; `deleteAsset(id)`.
  - Ids: platform ids, `b64:` (types the platform does not accept, wrapped as text) and `local:` (IndexedDB).
- **Helpers**: `errorText(e)` (pt-BR), `sizeOf`, `MAX_DOC_BYTES`.

### `TR.data`
- **`cfg`**: `get` / `set(patch, {summary, silent})` / `watch`.
- **`areas`**: `list({archived})` / `watch` / `get` / `create` / `update(id, patch, {summary})` / `remove`.
- **`tasks`**:
  - Reading: `list(areaId, {archived, status})`, `watch(areaId, cb)`, `watchOne`, `get`.
  - **Drafts**:
    - `create(areaId, o)` creates a draft.
    - `saveDraft(id, patch)` saves with no version.
    - `finalize(id, patch)` marks the task ready, writes **version 1 (the original)** and logs "criou a tarefa".
  - **`change(id, patch, {summary, confirmText, confirm, ok, danger, action})` → `Promise<boolean>`**
    - Shows "Tem certeza que quer alterar esta tarefa?" with a summary in plain language.
    - Then saves the task, writes version n+1 and logs the change.
    - Returns `false` if the user cancels.
  - **`archive(ids, bool)`**: asks for confirmation, writes a version and a log entry, and sets `archivedAt` (or clears it).
  - **`pin(id, bool)`**: no confirmation and no version; writes a log entry.
  - **`setMeta(id, patch)`**: only `lastRunAt`, `runCount`, `pop` and `video`, with no confirmation, version or log.
  - **Versions**: `versions(id)`, `version(id, n)`, `revert(id, n)` (asks for confirmation and creates a new version), `describeChange(task, patch)`.
  - At most 60 versions are kept; version 1 is always kept.
- **`chats`**: `get` / `append` / `replace` / `watch`. Keeps the last 200 messages within 200 KB.
- **`runs`**: `add(taskId, run)` aggregates per task+month, updates `lastRunAt` and `runCount`, and logs "executou para N clientes — …". `list(taskId, {limit})`.
- **`vault`**: `getCfg` / `setCfg(p)` / `watchCfg`.
- **`vaultItems`**: `list` / `watch` / `save` / `remove`. Metadata only, on a field whitelist.
- **Secret scrubbing**: every write removes keys that look like secrets (password, senha, apiKey, token, pin, otp…).

### `TR.auth`
- **State**: `ready`, `current()` (never includes `pw`), `isAdmin()`, `members()`, `memberName(id)`.
- **Entering and leaving**: `require()`, `logout()`, `setup({...})`, `login(login, pw)` → `{member}` or `{mustChange}`, `completeFirstAccess(...)`, `changePassword(old, new)`.
- **Team**: `team.list` / `add` / `update` / `deactivate` / `reactivate` / `resetPassword` / `remove` (= deactivate). Always keeps at least one active admin; an admin cannot deactivate their own account.
- **Passwords**: PBKDF2-SHA256, 210 000 iterations, 16-byte salt, constant-time comparison.
- **Session**:
  - Stored in `localStorage['taskrec.session']`.
  - Expires after 12 h without use, synced across tabs.
  - Emits `auth:changed`.
  - 5 wrong passwords lock login for 30 s.
- **Views**:
  - `setup`: company, admin name, user, department, password ×2.
  - `login`: Entrar, "Esqueci minha senha" (names the admins), and step 2 of the first access (create your own password).
  - `team`: list, add (provisional password + Copiar), edit, deactivate/reactivate, provisional password.

### `TR.audit`
- **`log(action, {...})`**
  - Never throws.
  - Writes `logs/{yyyy-mm-dd}_{memberId}`, spilling to `_p2`… above 220 KB.
  - Emits `audit:logged`.
- **Reading**: `list({from, to, memberId, taskId, areaId, limit})`, `sentence(e)`, `parts(e)` (pt-BR lines: "Paulo Lima alterou a tarefa X — renomeou para “Y” · versão 3").
- **View `history`**:
  - Filters: person, area/task, period.
  - Grouped by day (Hoje/Ontem/…), with a "Versões" button and "Mostrar mais".
- **`openVersions(taskId)`**:
  - Lists versions with Atual/Original chips, who, when, the summary and "O que mudou".
  - Buttons "Voltar para esta versão" and "Voltar à versão original" (hidden when the current content is already the original).
  - Both ask for confirmation, then show a toast "Isso virou a versão M".

## Deviations from the contract
1. **`pin`** only writes a log entry, with no confirmation or version. Pinning is organization, not content.
2. **`pop` and `video`** are system fields (`setMeta`), with no confirmation or version.
3. **`saveDraft` on a ready task** delegates to `change`, so it asks for confirmation.
4. **`team.remove`** is the same as `deactivate`. History never loses its author.
5. **Extra APIs** (additions only):
   - `store.modify`, `deleteAsset`, `status`, `errorText`.
   - `tasks.setMeta`, `watchOne`, `version`, `describeChange`.
   - `chats.watch`, `vault.watchCfg`.
   - `auth.login`, `setup`, `completeFirstAccess`, `memberName`, `members`.
   - `audit.list`, `sentence`, `parts`.
6. **Extra bus events**: `store:status`, `audit:logged`.
7. **`store.watch`**: the callback gets a second argument `{fromCache, status}`, and it accepts the `onStatus` option.
8. **`b64:` asset ids**: for types the platform does not accept (xlsx/docx…).
9. **Login errors are specific** ("usuário não encontrado" vs "senha incorreta"). This allows enumerating logins, which is accepted because the `team` collection is readable by everyone in the organization anyway.
10. **`tasks.archive` writes `archivedAt`**, at ui's request.
11. **The UI tests use an http server** on 127.0.0.1. Under `file://`, Chromium lost sessionStorage/localStorage across reloads (47/100 and 5/100 measured), which made the reload flows flaky.

## How I tested
Build: `python3 build.py --out /tmp/tr-data/task-rec.html`. Playwright Chromium, deviceScaleFactor 1, console errors checked in every suite.

- **`node tests/data/store.test.js`** — **64/64**, in mock and local modes.
  - Path grammar, get/set/update/del, queries (where/orderBy/limit).
  - 256 KiB limit, per-document queue, modify/lease.
  - Shared watch (1 subscription per query) and the 10.5 s `slow` timer.
  - `unavailable` with resubscription, quota and resource_exhausted errors.
  - Cross-tab storage events, assets (`local:`, `b64:`, platform mock).
- **`node tests/data/data.test.js`** — **46/46**.
  - Draft → finalize (v1), change with confirm/cancel, versions, revert to v2 and to the original.
  - Archive (confirmation, version, `archivedAt` outside the snapshot), pin, setMeta.
  - Chat trimming, aggregated runs, aggregated logs and readable lines.
  - Vault metadata, secret scrubbing.
- **`node tests/data/ui.test.js`** — **74/74**, in local and mock modes over http. Stable across consecutive runs (5× at the previous 66 checks, 2× at the final 74).
  - setup (with errors).
  - Team: add, duplicate login, last-admin guard, deactivate, reactivate, provisional password (the old one stops working), non-admin user.
  - Login: unknown user, wrong password, "Esqueci minha senha", deactivated account, lock after 5 wrong attempts, first access with a new password.
  - Session expiry after 12 h.
  - change confirmation, history with filters, versions modal, revert to v2 and to the original.
- **`node tests/data/smoke.js`**: build loaded with `file://` and without `window.claude` → `setup` view in local mode, no console errors.
- **Screenshots reviewed** in `tests/data/shots/`: setup, setup-error, login, login-error, first-access, team, team-add, team-credentials, confirm-change, history, versions, versions-confirm, versions-after.

## Known gaps
- **Password hashes are readable**: the `team` collection is readable by everyone in the organization, so the PBKDF2 hashes are too. 210k iterations make brute force expensive, but it is not a secret.
- **The session is not a security boundary**: it is a `memberId` on the client and serves only attribution and the history. Anyone with access to the artifact can read the db directly.
- **Log retention**: logs have no retention or pruning. The `history` view queries `logs` with `limit 1000` per period, so very old periods may come back incomplete.
- **Local mode** (no db) is limited by the localStorage quota (~5 MB). The `quota_exceeded` error shows a friendly message.
- **Assets for non-editors**: without `assets: {upload: "interact"}` in the declaration, members who are not editors save files only on their own computer (`local:`). See `docs/requests/data-to-lead.md`.
- **Login lock is per tab**: the lock after 5 wrong passwords is kept in memory, in that tab only (it is reset on reload). It is a brake on guessing, not real protection; the real protection is the PBKDF2 cost.
- **Concurrency**: across devices the last write wins. Leases are used only for tasks (change/revert) and for setup.
- **Untested under `file://`**: `/_blob/<id>` URLs (they only exist on the platform). Under `file://`, `assetUrl` resolves through `assets.list()`.
- **Not mine**: the header (ui) shows a thin line at the top in the screenshots.
