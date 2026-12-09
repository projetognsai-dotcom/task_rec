# Report: vault node

`TR.vault` (CONTRACTS §9, SPEC §8) connects the company's Bitwarden vault to Task REC. The admin gets a guided chat that looks like the recording chat. The chat text is scripted. Claude (kind `vault.chat`) only answers the person's own questions. The view explains Bitwarden and connects it through secure forms. It creates one collection ("gaveta") per person, invites people, stores passwords and shows a passwords × people access matrix. Other parts of the app call a small API: the guide uses `status`/`pickItem`, exec/run use `ensureUnlocked`, and anything can use `canUse`. Without the desktop app, the whole flow runs on a built-in demo simulator.

## Files

| File | What it does |
|---|---|
| `src/js/65-vault.js` | `TR.vault`, the view `vault` (the admin chat and management screen; a kind page for everyone else), the secure modals (connect/unlock with the two-step code, the organization key, Nova senha/Alterar), the access matrix, `pickItem`, the chat secret guard and the demo simulator. The top of the file lists the API and the rules. |
| `src/css/65-vault.css` | `.vt-` styles. Built only on the tokens and classes of `10-base.css` (`.layout-chat`, `.thread`, `.bubble`, `.composer`, `.panel`, `.field`, `.check`, `.chip`). The choice pills copy the recording chat's style. |
| `tests/vault/lib.mjs` | Helpers: build to `/tmp/tr-vault`, open in plain Chromium (served over http, `?demo`), team setup, `choose`, `modal`, `until`, and `leakScan`. `leakScan` checks localStorage, sessionStorage, the audit log, vault cfg/items, the DOM, input values and the console. |
| `tests/vault/demo.test.mjs` | Demo end to end: 20 checks + 23 screenshots. |
| `tests/vault/paths.test.mjs` | Other paths in demo mode plus unit checks of the chat guard: 9 checks + 5 screenshots. |
| `tests/vault/engine.test.mjs` | Harness + **real engine**, with `tests/fixtures/fake-bw.mjs` as `bw` (`TR_BW_BIN`) and `tests/fixtures/fake-bw-api.mjs` as the organization Public API: 9 checks + 3 screenshots. |
| `docs/requests/vault-to-guide.md` | The default `vault.chat` mock answer asks for the e-mail in the chat; please change it. Also confirms what `status`/`pickItem` return. |
| `docs/requests/vault-to-data.md` | Information only: the additive `vault/cfg` fields (`memberLinks`, `peopleMode`) and the rule that the doc id is the Bitwarden id. |

## Public API

```js
TR.vault.open()                       // view 'vault'
TR.vault.status({refresh=true})       // → {configured, unlocked, loggedIn, installed, email, orgId, orgName, serverUrl,
                                      //    items, available, demo}  (does not start the engine just to look)
TR.vault.ensureUnlocked({reason})     // → Promise<boolean>; modal "Abrir o cofre" (single flight)
TR.vault.pickItem({kind, title})      // → {id, bwItemId, label, site, kind, members} | null
TR.vault.canUse(itemId, memberId?)    // sync, from the metadata cache; memberId defaults to the current person
TR.vault.items() ; TR.vault.lock() ; TR.vault.newItem({kind}) (admin) ; TR.vault.unlocked (getter)
// bus 'vault:status' {unlocked, configured, loggedIn} — only when one of them changes
// test hooks: TR.vault._call, TR.vault._demo, TR.vault._looksSecret
```

**Ids.** The metadata doc id is the Bitwarden item id (`vaultitems/{bwItemId}`, `id === bwItemId`). This lets exec pass `task.access.vaultItemId` / `step.secret.itemId` straight to `vault.fill` / `clientCert.passphraseItemId`, while run can still look the item up with `vaultItems.list()` by `id`.

## The conversation (admin)

1. **Entender o cofre**: what Bitwarden is, with 4 cards: AES-256 end to end, zero knowledge, open source and audited, and "a IA nunca vê as senhas" (no conversations, history, logs, POPs or videos).
2. **Conta da empresa?** Sim / Não / Não sei. "Não" shows 4 illustrated steps with the links `https://bitwarden.com/pricing/business/` and `https://vault.bitwarden.com/#/register` and the note "Teams for more than 2 people".
3. **Conectar**: secure modal with e-mail, senha mestra (eye toggle) and server (US / EU / company server). Then the two-step code, the new-device code or the method choice, as the engine asks. It calls `vault.login` / `vault.code`.
4. **Organização**: 0 orgs → how to create one; 1 → "É essa?"; several → choose.
5. **Gavetas**: one collection per active person, named `Task REC · Nome` (the login is added when two people share a name). `cfg.memberCollections`.
6. **Pessoas**: two cards.
   - Automatic: the organization key goes into a secure modal (`vault.api.connect`). The person checks e-mails (prefilled). Then `vault.api.invite` / `setMemberCollections`, and the key is disconnected right away. The person is reminded to click "Confirmar" in Members.
   - Manual: illustrated Admin Console steps and a "Feito" tick per person.
7. **Senhas**: the Nova senha form. Fields: tipo (login / gov.br / certificado A1), nome, site, usuário, senha, and "Quem pode usar" checkboxes. The site address is required for login and gov.br (optional for the A1 certificate), and the field says why: the engine types the password only on pages of that site (`VAULT_ORIGIN` otherwise). Saving calls `vault.createItem` → `TR.data.vaultItems.save` (which writes the audit). In the demo the list stays in this browser instead (see Demo mode). Then the access matrix follows.
   - Each checkbox calls `vault.setItemCollections`. It refuses to leave zero people.
   - The ⋯ menu has Alterar (lists the changes and asks for confirmation; an empty password keeps the old one) and Remover (danger confirmation, `vault.deleteItem`).

When the vault is already configured, the view opens on management. The options are Nova senha, Pessoas no cofre (creates missing collections for people who joined later), Como funciona, and Usar outra organização (asks for confirmation). The right panel shows open/closed with Fechar/Abrir, the step checklist, counts, and "A IA nunca vê as senhas".

Non-admins see "Só o administrador configura o cofre". The page names the admins, lists the passwords this person can use, and has "Abrir o cofre neste computador".

## Secrets

- Secrets are typed only in the modals: `type=password`, `autocomplete=off`, `data-lpignore`/`data-1p-ignore`, and no `<form>` (no browser save prompt). Values are read when the engine is called and cleared right after. Every input is emptied when the modal closes.
- Only error **codes** are logged (`[vault] login VAULT_AUTH`).
- The chat lives in memory only. `looksSecret` blocks passwords, `chave: valor` pairs, strong tokens and 6–8-digit codes. Such a message is shown as "•••••• (apagado por segurança)" and is never sent. The Claude prompt holds only metadata (counts, stage, recent questions).
- **Per-person vault**: `unlockedBy` (a member id, in sessionStorage) records who typed the senha mestra.
  - When the Task REC user changes or logs out, the vault is locked.
  - A vault opened by someone else counts as closed: `ensureUnlocked` locks it and asks for this person's own account (e-mail prefilled from `memberLinks`).
- The demo simulator drops passwords and keeps only `hasPassword`.

## Demo mode (no desktop app)

Every `vault.*` command is simulated in the page, and the demo's vault **config and password list stay in this
browser** (`TR.vault._data` shows where). Nothing goes to the shared db or to the activity log, so trying the
demo never changes the office's real vault (PLAT-4). The areas screen and the run screen read the demo's state
from `TR.vault.status()` / `TR.vault.items()`, so the "ligado" chip and the password names still show.

## Limited access and Claude switched off

- **View-only access (PLAT-2).** For someone whose share level is "Pode ver" (Viewer), "Configurar cofre" still
  opens (for an admin), but it explains `TR.store.READ_ONLY_TEXT` and offers only "Como funciona" and "Voltar".
  Saving the settings, Nova senha, Alterar and Remover are refused before anything reaches Bitwarden. The demo
  is not affected (its data stays in the browser).
- **Claude switched off (PLAT-10).** When the platform refuses Claude for good (`TR.ai.blocked`), the chat
  says why once (`TR.ai.errorText`), then answers only from the ready-made answers and never says "pergunte de
  novo daqui a pouco".

## How it was tested

`python3 build.py --out /tmp/tr-vault/task-rec.html`, then:

- `node tests/vault/demo.test.mjs` → **20/20**. It covers:
  - the public API before setup, then intro → safety cards;
  - a free question answered through `vault.chat`, which comes back to the pending question;
  - a password typed in the chat (blocked, no AI call);
  - "Não" → links;
  - connect: wrong password (field cleared), eye toggle, 2-step code, then the `vault:status` event;
  - org, then 3 collections;
  - automatic invitations (a personal key is refused, then the organization key; prefilled admin e-mail; the key is disconnected afterwards);
  - 3 passwords (login / gov.br / A1), checking that the metadata id equals the Bitwarden id and that the demo vault keeps no password;
  - matrix give/take, and refusing to leave zero people;
  - edit with confirmation; remove with confirmation;
  - pickItem (no secret-looking keys), `canUse`, `ensureUnlocked`;
  - reload: locked, then unlock asks only for the senha mestra;
  - leak scan; Bruno's kind page, where the vault was locked when the user changed, and he signs in with his own account;
  - no console errors.

  Ran about ten times; one timing flake was found and fixed (the lock now happens on the user change, not later).
- `node tests/vault/paths.test.mjs` → **9/9**. It covers:
  - 18 guard phrases (8 must block, 10 must pass, e.g. "Esqueci a senha mestra, e agora?");
  - "Não sei", then a refused code and starting over;
  - the manual way (link to Members, tick saved);
  - an empty pickItem → "Guardar uma nova" with the kind preselected → the new item is selected;
  - a person who joined later → "Criar 1 gaveta que falta";
  - "Usar outra organização" → cancel;
  - an 820 px window (the panel hides);
  - leak scan and no console errors.
- `node tests/vault/engine.test.mjs` → **9/9**, with the real engine and fake `bw` + fake Public API. It covers:
  - wrong password: the engine's pt-BR message is shown, never the password;
  - a two-step code;
  - a company server on `http://127.0.0.1`;
  - `bw` collections created with the right names;
  - 2 invitations + 1 PUT through the Public API, with the key forgotten afterwards;
  - `bw` really holds the item password, while Task REC holds only metadata;
  - matrix → `bw` collections; edit → new password in `bw`; remove;
  - lock, then unlock (senha mestra only), then pickItem;
  - **no secret** in page storage, audit, DOM, console, the engine log, or any `bw` argv (the fake `bw` echoes the wrong password on stderr on purpose).
- All screenshots (deviceScaleFactor 1, in `/tmp/tr-vault/shots`) were looked at. Fixes made from them:
  - option cards misaligned;
  - invite rows that moved when a status chip appeared;
  - the matrix row header was a flex `th`, which broke the table, and the checkboxes were off the baseline;
  - the thread not following late-drawn cards;
  - "Contabilidade Exemplo" echoed instead of "Sim, é essa";
  - a double check mark;
  - safety cards repeated on every free question.

Bugs found by the engine test and fixed:
- The chosen company server was not saved to `cfg.serverUrl`, so the organization key went to api.bitwarden.com.
- The engine's pt-BR `VAULT_AUTH` message was replaced by "Algo deu errado".

## Deviations

- `vault/cfg` has extra additive fields: `memberLinks {memberId: {email, bwMemberId, status, manual, at}}` and `peopleMode`. Team members have no e-mail, so the invitation e-mail is kept here. It is not a secret.
- The `vaultitems` doc id is the Bitwarden id (see Ids).
- A company server may be `http://localhost` / `http://127.0.0.1`. Every other address must be `https://`.
- Extra API: `items()`, `lock()`, `newItem()`, `unlocked`.
- `vault:status` also carries `configured` and `loggedIn`.
- Locking when the Task REC user changes is not in the contract. It is a safety addition.

## Known gaps

- Not tested against real Bitwarden servers (no network to them). The fakes copy CLI 2026.11 and the Public API.
- `NEED_2FA_METHOD` (choosing the two-step method) is handled in the UI but is not simulated in demo, and the fake `bw` has no such case. It was not exercised end to end.
- The access matrix and "Quem pode usar" change only Bitwarden **collections**. A person also needs to be a confirmed member of the organization; the Bitwarden "Confirmar" step after the invite is accepted cannot be automated. Task REC tells the admin, and "Pessoas no cofre" shows "convidada" until then. Whether an invitation was accepted is not polled.
- Owners/admins of the organization see every collection in Bitwarden anyway. For them, `canUse` and the picker's "Sem acesso para você" reflect Task REC's own list, not Bitwarden's rights.
- The chat guard is a heuristic. A plain lowercase word written as a password inside a question can get through. Earlier questions (which passed the guard) go into the next Claude prompt as context.
- With no Claude (`TR.ai.available()` false), free questions get a short built-in FAQ answer. This path was not covered by a test.
- The guide's default `vault.chat` mock text asks for the e-mail in the chat (request to guide).
