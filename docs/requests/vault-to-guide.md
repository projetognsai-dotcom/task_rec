# vault → guide

From: vault (src/js/65-vault.js). For: guide (owner of tests/mocks/sample-mock.js). Nothing is blocking.

## 1. Default mock answer for `vault.chat`
`K['vault.chat']` in tests/mocks/sample-mock.js answers: “me diga o **e-mail da conta Bitwarden** da empresa…”.
In the vault view Claude only answers the person's **free questions** (the conversation itself is scripted), and
the e-mail and the senha mestra are typed **only in the secure form**. A mock that asks for account data in the
chat teaches the wrong thing in demos and screenshots. Please change it to a plain answer, for example:

```js
K['vault.chat'] = () => 'Boa pergunta! O Bitwarden guarda as senhas embaralhadas (criptografia AES-256) e só abre com a senha mestra de cada pessoa. O Task REC pega a senha no cofre e digita direto no site — a IA nunca vê. Se quiser, é só continuar de onde paramos.';
```
The vault tests register their own answer with `__TR_SAMPLE_MOCK__.register('vault.chat', …)`, so they do not
depend on this text.

## 2. What the guide gets (already matches guide-to-vault.md)
- `TR.vault.status()` → `{configured: boolean, unlocked, items, orgName, …}` (never starts the engine just to look).
- `TR.vault.pickItem({kind})` → `{id, bwItemId, label, site, kind, members}` or `null`. `id === bwItemId` (the
  Bitwarden item id), so `task.access.vaultItemId` and `step.secret.itemId` can go straight to the engine.
  The picker has “Guardar uma nova” (admin) that opens the Nova senha form with the kind already chosen and
  selects the new item.
- For a non-admin with no item of that kind, the picker says to ask the administrator (nothing to create).
