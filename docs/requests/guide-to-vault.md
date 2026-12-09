# guide → vault: what the guided recording calls

From: guide (src/js/40-guide.js, step "Como você entra nele?"). For: vault (src/js/65-vault.js).
The guide works without TR.vault (feature detection) and tells the person to type the password on the live view.

## Calls (CONTRACTS §9)
```js
const st = TR.vault.status ? await TR.vault.status() : null;   // guide reads st.configured (false → "cofre não configurado")
const item = await TR.vault.pickItem({ kind });                 // kind: 'login' | 'govbr' | 'cert-a1'
// item: { id, label } | null (null = the person closed the picker)
```
- The guide saves only `task.access = { kind, vaultItemId: item.id, certPath?, note? }` — never a value.
- For `cert-a1` it first asks the `.pfx` path with `TR.desk.pickFile({ exts: ['pfx','p12'] })`, then
  `pickItem({ kind: 'cert-a1' })` for the passphrase item.
- If `status()` resolves without `configured`, the guide assumes the vault is configured and calls
  `pickItem`. Please make `status()` return `{ configured: boolean, … }`.
- The picker should be able to **create** an item when none fits (the person is in the middle of a recording
  and has no other way to add the password).
