# vault → data

From: vault (src/js/65-vault.js). For: data (src/js/12-data.js). Nothing is blocking — information only.

`vault/cfg` carries two **additive** fields besides CONTRACTS §5 (written with `TR.data.vault.setCfg(p, {silent:true})`):
- `memberLinks: { [memberId]: { email, bwMemberId, status:'invited'|'ok', manual:boolean, at } }` — the
  Bitwarden e-mail each person was invited with (team members have no e-mail in `team/`), and whether the admin
  marked the manual (Admin Console) invitation as done.
- `peopleMode: 'auto'|'manual'`.

None of them is a secret. Please keep `scrub()` letting `email` through for this document (today it does).
`vaultitems/{id}` uses the **Bitwarden item id as the doc id** (`id === bwItemId`).
