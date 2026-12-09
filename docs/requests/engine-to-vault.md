# engine → vault

Nothing is blocking. These are the details of the `vault.*` commands for `TR.vault` (65-vault.js).
CONTRACTS §7 holds; extras are marked **addition**.

## Rule
No secret ever comes back: not in results, events, error messages or the engine log. Passwords go to
`bw` through environment variables (`--passwordenv`) or through the child's **stdin** (base64 JSON for
`create`/`edit`), **never on the command line**. That is an addition to the contract's "env vars only":
`bw create/edit` only take the item on argv or stdin, and stdin is not visible in the process list.
The session key (`BW_SESSION`) lives only in the engine's memory. When the engine restarts, the vault
is locked again: `vault.status.unlocked` goes back to false, and the person types the master password.

## Login (the person's own account)
- `vault.login {email, password, serverUrl?, method?, code?}`. `serverUrl`: `https://vault.bitwarden.com`
  (default, US), `https://vault.bitwarden.eu` (EU) or a self-hosted address. The engine runs `bw config
  server` when needed (logging out first).
  Result `{loggedIn:true, unlocked:true, email}`. Errors to handle:
  - `NEED_2FA` (`error.stage:'2fa'`): ask for the code from the authenticator app or e-mail, then call
    **`vault.code {code}`** (or `vault.login {code}`). The `bw` login waits up to 10 minutes.
  - `NEED_DEVICE_CODE` (`error.stage:'device'`): first login on this computer. Bitwarden e-mailed a
    code. Same `vault.code {code}`.
  - `NEED_2FA_METHOD` (`error.methods:[{id,label}]`): the account has several two-step methods. Call
    `vault.login` again with `method:id`.
  - `CODE_INVALID`: the code was refused. Start `vault.login` again (the `bw` process has ended).
  - `VAULT_AUTH` (wrong e-mail/master password), `VAULT_OFFLINE`, `TIMEOUT`, `VAULT_NOT_INSTALLED`,
    `VAULT_ERROR`, `NO_PENDING` (a `vault.code` with no login waiting), `BAD_ARGS`.
- **Addition:** `method:'apikey'` with `{clientId, clientSecret, password}` uses the *personal* API key
  (`bw login --apikey`), then unlocks with the master password. This avoids the new-device e-mail code.
- `vault.unlock {password}` → `{unlocked:true}` (`VAULT_AUTH` with “A senha mestra não confere…”).
  `vault.lock` → `{unlocked:false}`. **Addition:** `vault.logout` → `{loggedIn:false}`.
- `vault.status` → `{installed, loggedIn, unlocked, email, serverUrl, lastSync, apiConnected,
  pending:'2fa'|'device'|null}`.
- Commands that need the open vault throw `VAULT_LOCKED` (“O cofre está fechado…”) or
  `VAULT_NOT_LOGGED`.

## Organization data (through `bw`)
- `vault.orgs` → `[{id, name}]`. `vault.collections {orgId}` → `[{id, name, organizationId}]`.
  `vault.createCollection {orgId, name, memberIds?}` → `{id, name, organizationId}` (`memberIds` =
  organization member ids that get access).
- `vault.members {orgId}` → `[{id, email, name, status, type}]`.
- `vault.items {orgId?, collectionId?, search?}` → metadata only: `[{id, name, uri, username,
  collectionIds, organizationId, type, hasPassword, hasTotp, revisionDate}]`.
- `vault.createItem {orgId, collectionIds, name, uri, username, password, totp?, notes}` → `{id}`. An
  organization item needs at least one collection (`BAD_ARGS` otherwise).
  `vault.updateItem {id, name?, uri?, username?, password?, totp?, notes?}`: an empty or missing
  `password` keeps the old one. `vault.deleteItem {id}`. `vault.setItemCollections {id, orgId,
  collectionIds}` → `{id, collectionIds}` (who can use this password). `vault.sync` → `{synced, at}`.
- `vault.fill {sessionId, itemId, field:'username'|'password'|'totp', ref|target}` → `{filled, field}`.
  The field gets `data-tr-vault-item`/`data-tr-vault-field`. Password and TOTP are drawn as dots, even in
  a text field. A recording that sees it produces `fillSecret` with `secret:{itemId, field}`.
- A certificate password from the vault: `browser.open {clientCert:{pfxPath, passphraseItemId, origin}}`
  (the item's password field).

## Organization Public API (members and invitations)
- `vault.api.connect {clientId, clientSecret, serverUrl?}` → `{connected, apiHost}`. The key is the
  organization's (Admin Console → Configurações → Informações da organização → Chave de API) and is
  kept only in memory. Hosts: US `identity.bitwarden.com`/`api.bitwarden.com`, EU
  `identity.bitwarden.eu`/`api.bitwarden.eu`, self-hosted `<server>/identity` and `<server>/api`. Without
  `serverUrl`, the server of the logged-in `bw` is used. **Addition:** `identityUrl` + `apiUrl` to give
  them by hand; `vault.api.status`, `vault.api.disconnect`.
- `vault.api.members` → `[{id, userId, name, email, type, status, collections:[ids]}]`.
- `vault.api.invite {email, collectionIds, type?=2 (User)}` → member (status 0 = invited).
- `vault.api.setMemberCollections {memberId, collectionIds}` → member. The type and permissions are kept.
- Errors: `API_NOT_CONNECTED`, `API_AUTH` (key refused or no permission), `API_ERROR` (Bitwarden refused;
  its message is in parentheses, e.g. already invited), `NOT_FOUND`, `VAULT_OFFLINE`.

Tested with a fake `bw` that behaves like CLI 2026.11 (`tests/fixtures/fake-bw.mjs`: prompts, stdout and
stderr split, exit codes, and a wrong password echoed on stderr to prove that the engine never forwards
it) and a fake server for the Public API (`tests/fixtures/fake-bw-api.mjs`). Real Bitwarden servers
were not reachable from the test machine.
